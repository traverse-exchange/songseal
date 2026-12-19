/** @deprecated Use branding/scripts/generate-assets.mjs */
import { pathToFileURL } from "node:url";

await import(pathToFileURL(new URL("../branding/scripts/generate-assets.mjs", import.meta.url)).href);