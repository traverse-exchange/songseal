// Runs before any other page code, here and, on iPhone, in every frame.
// Browsers give a page no setting that turns WebRTC off, and the page policy does not cover it.
// Songseal never uses WebRTC, so its entry points are removed.
for (const name of ["RTCPeerConnection", "webkitRTCPeerConnection"]) {
  if (name in globalThis) {
    Object.defineProperty(globalThis, name, { value: undefined, writable: false, configurable: false });
  }
}
