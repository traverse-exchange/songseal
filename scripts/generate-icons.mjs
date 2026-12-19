/**
 * Generates Songseal app icons from public/favicon.svg (requires sharp).
 */
import sharp from "sharp";
import { readFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.join(root, "..");
const svgPath = path.join(projectRoot, "public", "favicon.svg");
const buildDir = path.join(projectRoot, "build");

const sizes = [16, 32, 48, 64, 128, 256, 512, 1024];

await mkdir(buildDir, { recursive: true });
const svg = await readFile(svgPath);

const png1024 = await sharp(svg).resize(1024, 1024).png().toBuffer();
await sharp(png1024).toFile(path.join(buildDir, "icon.png"));

const iconsDir = path.join(buildDir, "icons");
await mkdir(iconsDir, { recursive: true });
for (const size of sizes) {
  if (size >= 16) {
    await sharp(svg)
      .resize(size, size)
      .png()
      .toFile(path.join(iconsDir, `${size}x${size}.png`));
  }
}

console.log(`Icons written under ${buildDir}/ (icon.png + icons/)`);