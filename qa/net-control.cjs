// Positive control: one real outside connection made by the app's own executable.
require("node:https").get("https://example.com/", (r) => { console.log("control status", r.statusCode); r.resume(); r.on("end", () => process.exit(0)); })
  .on("error", (e) => { console.log("control error", e.code); process.exit(1); });
setTimeout(() => process.exit(2), 15000);
