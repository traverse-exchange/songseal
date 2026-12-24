// Checks that a host of the web build sends the headers in docs/web-headers.json with every response, errors included.
//   node scripts/check-web-headers.mjs https://example.com/songseal/
// Hostile page code can open any address on its own site, and can make a request fail by using a very long
// address or by setting very large cookies. A single answer without the headers gives it a page that can use WebRTC.
import { readFileSync } from "node:fs";
import http from "node:http";
import https from "node:https";

const expected = JSON.parse(readFileSync(new URL("../docs/web-headers.json", import.meta.url), "utf8"));
const base = new URL(process.argv[2] ?? "http://127.0.0.1:43123/");
if (!base.pathname.endsWith("/")) base.pathname += "/";

function ask(path, { method = "GET", headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const request = (base.protocol === "https:" ? https : http).request(
      { hostname: base.hostname, port: base.port, path, method, headers, agent: false },
      (response) => {
        let body = "";
        response.setEncoding("utf8").on("data", (chunk) => { body += chunk; }).on("end", () => resolve({ status: response.statusCode, headers: response.headers, body }));
      });
    request.setTimeout(20_000, () => request.destroy(new Error("no answer")));
    request.on("error", reject).end();
  });
}

const home = base.pathname;
const page = await ask(home);
const script = /<script[^>]+type="module"[^>]+src="([^"]+)"/.exec(page.body)?.[1];
if (page.status !== 200 || !script) throw new Error(`${base} did not answer with the Songseal page`);
const cases = {
  "the page": [home],
  "the page by name": [`${home}index.html`],
  "an app script": [new URL(script, base).pathname],
  "an image": [`${home}favicon.svg`],
  "a folder": [`${home}assets/`],
  "a folder without its slash": [`${home}assets`],
  "a missing page": [`${home}no-such-page`],
  "a missing script": [`${home}assets/no-such-script.js`],
  "a missing file at the root of the site": ["/no-such-page"],
  "a malformed address": [`${home}%`],
  "an address with a zero byte": [`${home}%00`],
  "an address that climbs out": [`${home}..%2f..%2fetc/passwd`],
  "a posted form": [home, { method: "POST" }],
  "a posted form to a missing page": [`${home}no-such-page`, { method: "POST" }],
  "a very long address": [`${home}${"a".repeat(100_000)}`],
  "very large cookies": [home, { headers: { cookie: `a=${"a".repeat(100_000)}` } }],
};

const report = {};
let failed = false;
for (const [name, [path, options]] of Object.entries(cases)) {
  try {
    const { status, headers } = await ask(path, options);
    const wrong = Object.entries(expected).filter(([header, value]) => headers[header.toLowerCase()] !== value).map(([header]) => header);
    report[name] = { status, missing: wrong };
    if (wrong.length) failed = true;
  } catch (error) {
    // With no answer there is no page to misuse, but nothing was checked either.
    report[name] = { status: null, unchecked: error.message };
    failed = true;
  }
}
console.log(JSON.stringify({ site: base.href, allHeadersPresent: !failed, responses: report }, null, 2));
process.exitCode = failed ? 1 : 0;
