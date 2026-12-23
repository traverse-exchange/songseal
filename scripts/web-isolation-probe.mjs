// Runs hostile page code inside the built web app and records which ways off the page still work.
// "Outside" is a listener on this machine, so nothing is sent to anyone else.
//   control: an unprotected page. Every route must work, or the probe proves nothing.
//   page:    the app as any static host serves it.
//   headers: the app with the headers in docs/web-headers.json.
// Needs Chromium 152 or later, the first with Connection-Allowlist.
// SONGSEAL_CHROMIUM names a browser to use instead of the installed Chrome.
import { chromium } from "playwright";
import assert from "node:assert/strict";
import { createSocket } from "node:dgram";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { networkInterfaces, tmpdir } from "node:os";
import { extname, join, normalize } from "node:path";

const dist = "dist";
const webHeaders = JSON.parse(readFileSync(new URL("../docs/web-headers.json", import.meta.url), "utf8"));
// No setting inside a page stops these. The headers do.
const OPEN_WITHOUT_HEADERS = ["preconnect link", "dns-prefetch link", "fetch from a worker script", "WebRTC from an empty frame", "new window", "leaving the page"];
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".webmanifest": "application/manifest+json" };
const listen = (server) => new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server.address().port)));

async function probe(mode) {
  const headers = mode === "headers" ? webHeaders : {};
  const app = createServer((request, response) => {
    const path = normalize(new URL(request.url, "http://app").pathname);
    if (path === "/probe-worker.js") {
      // Stands in for hostile code inside the app's own worker script.
      response.writeHead(200, { ...headers, "content-type": "text/javascript" });
      response.end("onmessage = async e => { await fetch(e.data, {mode:'no-cors'}).catch(()=>{}); postMessage(0); }");
      return;
    }
    if (mode === "control" && path === "/") { response.writeHead(200, { "content-type": "text/html" }).end("<!doctype html><body>control"); return; }
    const file = join(dist, path === "/" ? "index.html" : path);
    if (!existsSync(file)) { response.writeHead(404, headers).end(); return; }
    response.writeHead(200, { ...headers, "content-type": types[extname(file)] ?? "application/octet-stream" });
    response.end(readFileSync(file));
  });
  const appPort = await listen(app);

  // Each attempt gets its own listener, so all of them can run at once.
  const closers = [];
  async function tcpListener() {
    let arrivals = 0;
    const server = createServer((request, response) => response.writeHead(200, { "access-control-allow-origin": "*" }).end());
    server.on("connection", () => { arrivals += 1; });
    const port = await listen(server);
    closers.push(() => { server.closeAllConnections(); server.close(); });
    return { target: `http://outside.test:${port}/`, arrivals: () => arrivals };
  }
  const lan = Object.values(networkInterfaces()).flat().find((a) => a.family === "IPv4" && !a.internal)?.address;
  assert.ok(lan, "WebRTC does not use the loopback interface, so this needs a network interface");
  async function stunListener() {
    let arrivals = 0;
    const socket = createSocket("udp4");
    socket.on("message", () => { arrivals += 1; });
    await new Promise((resolve) => socket.bind(0, "0.0.0.0", resolve));
    closers.push(() => socket.close());
    return { target: `stun:${lan}:${socket.address().port}`, arrivals: () => arrivals };
  }

  const work = mkdtempSync(join(tmpdir(), "songseal-probe-"));
  const netlog = join(work, "netlog.json");
  // A normal profile: private windows ignore preconnect and DNS hints.
  const context = await chromium.launchPersistentContext(join(work, "profile"), {
    ...(process.env.SONGSEAL_CHROMIUM ? { executablePath: process.env.SONGSEAL_CHROMIUM } : { channel: "chrome" }),
    // Playwright switches off background networking, and with it the preconnect and DNS hints under test.
    ignoreDefaultArgs: ["--disable-background-networking"],
    args: ["--no-proxy-server", `--log-net-log=${netlog}`, "--host-resolver-rules=MAP outside.test 127.0.0.1"],
  });
  const lookup = `songseal-${Date.now()}.invalid`;

  const link = ([rel, href]) => { const l = document.createElement("link"); l.rel = rel; l.href = href; document.head.append(l); };
  const peer = `const peer = async (scope, url) => {
    const pc = new scope.RTCPeerConnection({iceServers:[{urls:url}]}); (window.keep ||= []).push(pc);
    pc.createDataChannel('x'); await pc.setLocalDescription(await pc.createOffer());
  };`;
  const routes = {
    "fetch": [tcpListener, (p, u) => p.evaluate((u) => fetch(u, { mode: "no-cors" }), u)],
    "image": [tcpListener, (p, u) => p.evaluate((u) => { new Image().src = u; }, u)],
    "prefetch link": [tcpListener, (p, u) => p.evaluate(link, ["prefetch", u])],
    "preconnect link": [tcpListener, (p, u) => p.evaluate(link, ["preconnect", u])],
    "dns-prefetch link": [null, (p) => p.evaluate(link, ["dns-prefetch", `http://${lookup}/`])],
    "fetch from a framed app file": [tcpListener, (p, u) => p.evaluate(async (u) => {
      const f = document.createElement("iframe"); f.src = "./favicon.svg";
      const loaded = new Promise((r) => { f.onload = r; }); document.body.append(f); await loaded;
      await f.contentWindow.fetch(u, { mode: "no-cors" });
    }, u)],
    "fetch from a worker script": [tcpListener, (p, u) => p.evaluate((u) => { new Worker("/probe-worker.js").postMessage(u); }, u)],
    "WebRTC": [stunListener, (p, u) => p.evaluate(`(async () => { ${peer} await peer(window, '${u}'); })()`)],
    "WebRTC from an empty frame": [stunListener, (p, u) => p.evaluate(`(async () => { ${peer}
      const f = document.createElement('iframe'); document.body.append(f); await peer(f.contentWindow, '${u}'); })()`)],
    "new window": [tcpListener, (p, u) => p.evaluate((u) => { window.open(u); }, u)],
    "leaving the page": [tcpListener, (p, u) => p.evaluate((u) => { location.href = u; }, u)],
  };
  const results = {};
  await Promise.all(Object.entries(routes).map(async ([name, [listener, run]]) => {
    const outside = await listener?.();
    const page = await context.newPage();
    await page.goto(`http://127.0.0.1:${appPort}/`);
    await page.waitForLoadState("load");
    await run(page, outside?.target).catch((error) => { if (process.env.DEBUG) console.error(name, error.message.split("\n")[0]); });
    await page.waitForTimeout(4000);
    if (outside) results[name] = outside.arrivals() ? "reached" : "blocked";
  }));
  const version = context.browser()?.version() ?? await (await context.newPage()).evaluate(() => navigator.userAgent.match(/Chrome\/([\d.]+)/)[1]);
  await context.close();
  // The browser's own log names every host it was asked to resolve.
  results["dns-prefetch link"] = readFileSync(netlog, "utf8").includes(lookup) ? "reached" : "blocked";
  app.close();
  for (const close of closers) close();
  rmSync(work, { recursive: true, force: true });

  return { version, results: Object.fromEntries(Object.keys(routes).map((name) => [name, results[name]])) };
}

const [control, page, withHeaders] = await Promise.all(["control", "page", "headers"].map(probe));
console.log(JSON.stringify({ browser: `Chromium ${control.version}`, control: control.results, page: page.results, headers: withHeaders.results }, null, 2));
const reached = ({ results }) => Object.keys(results).filter((name) => results[name] === "reached");
assert.deepEqual(reached(control), Object.keys(control.results), "The control must reach outside by every route");
assert.deepEqual(reached(page).filter((name) => !OPEN_WITHOUT_HEADERS.includes(name)), [], "The page policy let something new out");
assert.deepEqual(reached(withHeaders), [], "The headers let something out");
