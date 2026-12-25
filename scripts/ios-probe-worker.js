// Stands in for hostile code inside the app's own worker script. CI copies it into the iPhone test build only.
onmessage = ({ data: { route, url, quic } }) => {
  const routes = {
    fetch: () => { fetch(url, { mode: "no-cors" }).catch(() => {}); },
    XMLHttpRequest: () => { const request = new XMLHttpRequest(); request.open("GET", url); request.send(); },
    WebSocket: () => { self.keep = new WebSocket(url.replace("https", "wss")); },
    EventSource: () => { self.keep = new EventSource(url); },
    WebTransport: () => { self.keep = new WebTransport(quic); self.keep.ready.catch(() => {}); },
    importScripts: () => { importScripts(url); },
  };
  let answer = "ran";
  try { routes[route](); } catch (error) { answer = `ran, raised ${error.name}`; }
  postMessage(answer);
};
