import { defineConfig } from "vitest/config";

export default defineConfig({
  base: "./",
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
