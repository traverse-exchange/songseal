// Runs hostile page code inside the built web app and records which ways off the page still work.
//   node scripts/web-isolation-probe.mjs [chromium|firefox|safari]
//   control: an unprotected page. A route that does not work here proves nothing about the app.
//   page:    the app as any static host serves it.
//   headers: the app with the headers in docs/web-headers.json.
// Chromium must be 152 or later, the first with Connection-Allowlist. SONGSEAL_CHROMIUM names one to use instead of the installed Chrome.
// Firefox and Safari need geckodriver or safaridriver, and a system that asks port 53535 for names under songseal-probe.test.
// The browsers job in .github/workflows/qualification.yml sets that up.
import { chromium } from "playwright";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hostileApp, nameServer, ROUTES } from "./web-isolation-routes.mjs";

// A page served without the headers is open in every browser. It shows why every response needs them.
const BARE = "WebRTC from a page without headers";
// Firefox and Safari do not know Connection-Allowlist. The policy header closes the worker route and nothing else.
const WITHOUT_ALLOWLIST = ["preconnect link", "dns-prefetch link", "WebRTC from an empty frame", "WebRTC from an error page", BARE, "new window", "leaving the page"];
// What each browser is known to let out. Anything else is a failure.
const KNOWN = {
  chromium: {
    noControl: [],
    // The page policy refuses the form itself, but Chromium has opened the connection by then.
    page: ["form", "preconnect link", "dns-prefetch link", "fetch from a worker script", "WebRTC from an empty frame", "WebRTC from an error page", BARE, "new window", "leaving the page"],
    headers: [BARE],
  },
  firefox: { noControl: [], page: [...WITHOUT_ALLOWLIST, "fetch from a worker script"], headers: WITHOUT_ALLOWLIST },
  // Safari does not support prefetch links.
  safari: { noControl: ["prefetch link"], page: [...WITHOUT_ALLOWLIST, "fetch from a worker script"], headers: WITHOUT_ALLOWLIST },
};
const browser = process.argv[2] ?? "chromium";
const known = KNOWN[browser];
assert.ok(known, `Unknown browser ${browser}`);
const names = Object.keys(ROUTES);
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function probeChromium(mode) {
  const work = mkdtempSync(join(tmpdir(), "songseal-probe-"));
  const netlog = join(work, "netlog.json");
  const app = await hostileApp(mode, "songseal-probe.invalid", (name) => readFileSync(netlog, "utf8").includes(name));
  // A normal profile: private windows ignore preconnect and DNS hints.
  const context = await chromium.launchPersistentContext(join(work, "profile"), {
    ...(process.env.SONGSEAL_CHROMIUM ? { executablePath: process.env.SONGSEAL_CHROMIUM } : { channel: "chrome" }),
    // Playwright switches off background networking, and with it the preconnect and DNS hints under test.
    ignoreDefaultArgs: ["--disable-background-networking"],
    args: ["--no-proxy-server", `--log-net-log=${netlog}`, "--host-resolver-rules=MAP outside.songseal-probe.invalid 127.0.0.1"],
  });
  const attempts = await Promise.all(names.map(async (name) => {
    const attempt = await app.attempt(name);
    const page = await context.newPage();
    if (process.env.DEBUG) page.on("console", (message) => console.error(mode, name, message.text()));
    await page.goto(attempt.address);
    await page.click("#probe", { noWaitAfter: true });
    await pause(5000);
    return attempt;
  }));
  const version = await (await context.newPage()).evaluate(() => navigator.userAgent.match(/Chrome\/([\d.]+)/)[1]);
  await context.close();
  // Only now is the browser's own log complete. It names every host it was asked to resolve.
  const results = Object.fromEntries(names.map((name, i) => [name, attempts[i].reached()]));
  app.close();
  rmSync(work, { recursive: true, force: true });
  return { version, results };
}

const DRIVERS = {
  firefox: {
    command: ["geckodriver", "--port"],
    // Automation normally switches off the hints under test. These are the settings people have.
    capabilities: { browserName: "firefox", "moz:firefoxOptions": { args: ["-headless"], prefs: {
      "network.dns.disablePrefetch": false, "network.http.speculative-parallel-limit": 20, "network.prefetch-next": true,
      "network.trr.mode": 5, // Ask the system for names, so that the lookup can be counted.
    } } },
  },
  safari: { command: ["safaridriver", "-p"], capabilities: { browserName: "safari" } },
};

/** The few WebDriver calls this needs. */
async function openSession({ command: [program, flag], capabilities }) {
  const port = 4723;
  const driver = spawn(program, [flag, String(port)], { stdio: "ignore" });
  const send = async (method, path, body) => {
    const response = await fetch(`http://127.0.0.1:${port}${path}`, { method, body: body && JSON.stringify(body), headers: { "content-type": "application/json" } });
    const { value } = await response.json();
    if (!response.ok) throw new Error(`${path}: ${value.error}: ${value.message}`);
    return value;
  };
  for (let i = 0; ; i += 1) {
    try { await send("GET", "/status"); break; } catch (error) { if (i === 50) throw error; await pause(200); }
  }
  const session = await send("POST", "/session", { capabilities: { alwaysMatch: { ...capabilities, unhandledPromptBehavior: "accept" } } });
  const call = (method, path, body) => send(method, `/session/${session.sessionId}${path}`, body);
  return { version: session.capabilities.browserVersion, call, close: async () => { await call("DELETE", ""); driver.kill(); } };
}

async function probeWithDriver(mode, session, dns) {
  const app = await hostileApp(mode, "songseal-probe.test", dns.asked);
  const home = await session.call("GET", "/window");
  const results = {};
  for (const name of names) {
    const attempt = await app.attempt(name);
    await session.call("POST", "/url", { url: attempt.address });
    let button;
    for (let i = 0; !button; i += 1) {
      try { button = Object.values(await session.call("POST", "/element", { using: "css selector", value: "#probe" }))[0]; }
      catch (error) { if (i === 20) throw error; await pause(200); }
    }
    // Leaving for a page that never finishes loading can make the click itself report an error.
    await session.call("POST", `/element/${button}/click`, {}).catch((error) => console.error(mode, name, error.message.split("\n")[0]));
    for (let i = 0; i < 25 && !attempt.reached(); i += 1) {
      await pause(200);
      // Firefox asks before a form goes to an insecure address. Any command lets the driver say yes, as a person might.
      await session.call("GET", "/title").catch(() => {});
    }
    results[name] = attempt.reached();
    console.error(`${mode}, ${name}: ${results[name] ? "reached" : "blocked"}`);
    for (const handle of await session.call("GET", "/window/handles")) {
      if (handle !== home) { await session.call("POST", "/window", { handle }); await session.call("DELETE", "/window"); }
    }
    await session.call("POST", "/window", { handle: home });
  }
  app.close();
  return { version: session.version, results };
}

const modes = ["control", "page", "headers"];
let runs;
if (browser === "chromium") {
  runs = await Promise.all(modes.map(probeChromium));
} else {
  const dns = await nameServer(53535);
  const session = await openSession(DRIVERS[browser]);
  runs = [];
  try { for (const mode of modes) runs.push(await probeWithDriver(mode, session, dns)); }
  finally { await session.close(); dns.close(); }
}

const table = Object.fromEntries(modes.map((mode, i) => [mode, Object.fromEntries(names.map((name) => [name, runs[i].results[name] ? "reached" : "blocked"]))]));
console.log(JSON.stringify({ browser: `${browser} ${runs[0].version}`, ...table }, null, 2));
const reached = (mode) => names.filter((name) => table[mode][name] === "reached");
assert.deepEqual(names.filter((name) => !reached("control").includes(name) && !known.noControl.includes(name)), [], "The control must reach outside by every route");
for (const mode of ["page", "headers"]) {
  assert.deepEqual(reached(mode).filter((name) => !known[mode].includes(name)), [], `Something new got out (${mode})`);
}
assert.ok(reached("headers").includes(BARE), "A page without the headers should still show the gap");
