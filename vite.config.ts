import { readFileSync } from "node:fs";
import type { ServerResponse } from "node:http";
import type { Plugin } from "vite";
import { defineConfig } from "vitest/config";

/** The headers any host of the web build should send. */
const webHeaders: Record<string, string> = JSON.parse(readFileSync(new URL("./docs/web-headers.json", import.meta.url), "utf8"));

/** Vite adds preview headers to files only. One response without them is a way out, so this adds them to errors too. */
const headersOnEveryResponse: Plugin = {
  name: "songseal-headers-on-every-response",
  configurePreviewServer({ httpServer }) {
    httpServer.prependListener("request", (_request: unknown, response: ServerResponse) => {
      const writeHead = response.writeHead;
      response.writeHead = function (this: ServerResponse, ...args: unknown[]) {
        for (const [name, value] of Object.entries(webHeaders)) this.setHeader(name, value);
        return Reflect.apply(writeHead, this, args);
      } as typeof writeHead;
    });
    // Node answers a malformed or oversized request itself, before any handler above.
    httpServer.prependListener("clientError", (error: NodeJS.ErrnoException, socket: import("node:net").Socket) => {
      if (!socket.writable) return;
      const status = error.code === "HPE_HEADER_OVERFLOW" ? "431 Request Header Fields Too Large" : "400 Bad Request";
      const headers = Object.entries(webHeaders).map(([name, value]) => `${name}: ${value}\r\n`).join("");
      socket.end(`HTTP/1.1 ${status}\r\n${headers}Connection: close\r\nContent-Length: 0\r\n\r\n`);
    });
  },
};

export default defineConfig({
  base: "./",
  plugins: [headersOnEveryResponse],
  server: {
    host: "127.0.0.1",
    port: 43123,
  },
  preview: {
    host: "127.0.0.1",
    port: 43123,
  },
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts"],
  },
});
