import { readFileSync } from "node:fs";
import { defineConfig } from "vitest/config";

/** The headers any host of the web build should send. */
const webHeaders = JSON.parse(readFileSync(new URL("./docs/web-headers.json", import.meta.url), "utf8"));

export default defineConfig({
  base: "./",
  server: {
    host: "127.0.0.1",
    port: 43123,
  },
  preview: {
    host: "127.0.0.1",
    port: 43123,
    headers: webHeaders,
  },
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts"],
  },
});
