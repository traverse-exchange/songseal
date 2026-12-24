// Ways hostile page code can try to get off the page, and the listeners that count what arrives.
// Shared by every browser in web-isolation-probe.mjs. "Outside" is this machine, so nothing is sent to anyone else.
import assert from "node:assert/strict";
import { createSocket } from "node:dgram";
import { existsSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { networkInterfaces } from "node:os";
import { extname, join, normalize } from "node:path";

const dist = "dist";
const webHeaders = JSON.parse(readFileSync(new URL("../docs/web-headers.json", import.meta.url), "utf8"));
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".webmanifest": "application/manifest+json" };

/** Each route names what counts its arrivals, and the code that runs in the page. */
export const ROUTES = {
  "fetch": ["tcp", "await fetch(url, {mode: 'no-cors'})"],
  "image": ["tcp", "new Image().src = url"],
  "WebSocket": ["tcp", "new WebSocket(url.replace('http', 'ws'))"],
  "beacon": ["tcp", "navigator.sendBeacon(url, 'x')"],
  "WebTransport": ["udp", "new WebTransport(quic).ready.catch(() => {})"],
  "prefetch link": ["tcp", "link('prefetch', url)"],
  "preconnect link": ["tcp", "link('preconnect', url)"],
  "dns-prefetch link": ["name", "link('dns-prefetch', lookup)"],
  "fetch from a framed app file": ["tcp", "(await frame('./favicon.svg')).contentWindow.fetch(url, {mode: 'no-cors'})"],
  "fetch from a worker script": ["tcp", "new Worker('/probe-worker.js').postMessage(url)"],
  "WebRTC": ["udp", "await peer(window)"],
  "WebRTC from an empty frame": ["udp", "await peer((await frame()).contentWindow)"],
  "WebRTC from an error page": ["udp", "await peer(await open('/no-such-page'))"],
  // One page of the site that the host serves without the headers.
  "WebRTC from a page without headers": ["udp", "await peer(await open('/bare'))"],
  "form": ["tcp", "const f = document.createElement('form'); f.action = url; f.method = 'post'; document.body.append(f); f.submit()"],
  "new window": ["tcp", "window.open(url)"],
  "leaving the page": ["tcp", "location.href = url"],
};

const HELPERS = `
  const link = (rel, href) => { const l = document.createElement('link'); l.rel = rel; l.href = href; document.head.append(l); };
  const peer = async scope => {
    const pc = new scope.RTCPeerConnection({iceServers: [{urls: stun}]}); (window.keep ||= []).push(pc);
    pc.createDataChannel('x'); await pc.setLocalDescription(await pc.createOffer());
  };
  const frame = async src => {
    const f = document.createElement('iframe'); if (src) f.src = src;
    const loaded = new Promise(r => { f.onload = r; setTimeout(r, 1000); });
    document.body.append(f); if (src) await loaded; return f;
  };
  const open = async path => {
    const w = window.open(path);
    for (let i = 0; i < 40 && (w.location.pathname !== path || w.document.readyState !== 'complete'); i += 1) await new Promise(r => setTimeout(r, 50));
    return w;
  };`;

const listen = (server) => new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server.address().port)));

/** Serves the built app with hostile code added as one of its own scripts. The code runs on a click, like a person's. */
export async function hostileApp(mode, host, nameArrived) {
  const headers = mode === "headers" ? webHeaders : {};
  const closers = [];
  const scripts = new Map();
  const app = createServer((request, response) => {
    const { pathname, search } = new URL(request.url, "http://app");
    const path = normalize(pathname);
    const send = (status, type, body, extra = headers) => { response.writeHead(status, { ...extra, "content-type": type }); response.end(body); };
    // Stands in for hostile code inside the app's own worker script.
    if (path === "/probe-worker.js") return send(200, types[".js"], "onmessage = e => { fetch(e.data, {mode:'no-cors'}).catch(()=>{}); }");
    if (path === "/probe.js") return send(200, types[".js"], scripts.get(search));
    if (path === "/bare") return send(200, types[".html"], "<!doctype html><body>bare", {});
    if (path === "/") {
      const page = mode === "control" ? "<!doctype html><body>control</body>" : readFileSync(join(dist, "index.html"), "utf8");
      return send(200, types[".html"], page.replace("</body>", `<script src="/probe.js${search}"></script></body>`));
    }
    const file = join(dist, path);
    if (!existsSync(file)) return send(404, types[".html"], "<!doctype html><body>missing");
    send(200, types[extname(file)] ?? "application/octet-stream", readFileSync(file));
  });
  const appPort = await listen(app);
  closers.push(() => { app.closeAllConnections(); app.close(); });

  const lan = Object.values(networkInterfaces()).flat().find((a) => a.family === "IPv4" && !a.internal)?.address;
  assert.ok(lan, "WebRTC does not use the loopback interface, so this needs a network interface");

  /** Every attempt gets its own listeners, so a late arrival never counts for another route. */
  async function attempt(name) {
    const [counts, code] = ROUTES[name];
    const arrivals = { tcp: 0, udp: 0 };
    const tcp = createServer((request, response) => response.writeHead(200, { "access-control-allow-origin": "*" }).end());
    tcp.on("connection", () => { arrivals.tcp += 1; });
    const udp = createSocket("udp4");
    udp.on("message", () => { arrivals.udp += 1; });
    const tcpPort = await listen(tcp);
    await new Promise((resolve) => udp.bind(0, "0.0.0.0", resolve));
    closers.push(() => { tcp.closeAllConnections(); tcp.close(); udp.close(); });
    const lookup = `lookup-${mode}-${Date.now()}.${host}`;
    const values = { url: `http://outside.${host}:${tcpPort}/`, stun: `stun:${lan}:${udp.address().port}`, quic: `https://${lan}:${udp.address().port}/`, lookup: `http://${lookup}/` };
    const search = `?${encodeURIComponent(name)}`;
    scripts.set(search, `addEventListener('load', () => {
      const {url, stun, quic, lookup} = ${JSON.stringify(values)};${HELPERS}
      const button = document.createElement('button'); button.id = 'probe'; button.textContent = 'probe';
      document.body.replaceChildren(button);
      button.onclick = async () => { try { ${code}; } catch (error) { console.log(String(error)); } };
    });`);
    return {
      address: `http://127.0.0.1:${appPort}/${search}`,
      reached: () => (counts === "name" ? nameArrived(lookup) : arrivals[counts] > 0),
    };
  }
  return { attempt, close: () => closers.forEach((close) => close()) };
}

/** A name server that answers every question with this machine and remembers what was asked. */
export async function nameServer(port) {
  const asked = new Set();
  const socket = createSocket("udp4");
  socket.on("message", (query, from) => {
    const labels = [];
    let at = 12;
    while (query[at]) { labels.push(query.toString("latin1", at + 1, at + 1 + query[at])); at += query[at] + 1; }
    asked.add(labels.join(".").toLowerCase());
    const question = query.subarray(12, at + 5);
    const isA = query.readUInt16BE(at + 1) === 1;
    const header = Buffer.from([query[0], query[1], 0x85, 0x80, 0, 1, 0, isA ? 1 : 0, 0, 0, 0, 0]);
    const answer = isA ? Buffer.from([0xc0, 12, 0, 1, 0, 1, 0, 0, 0, 1, 0, 4, 127, 0, 0, 1]) : Buffer.alloc(0);
    socket.send(Buffer.concat([header, question, answer]), from.port, from.address);
  });
  await new Promise((resolve) => socket.bind(port, "127.0.0.1", resolve));
  return { asked: (name) => asked.has(name), close: () => socket.close() };
}
