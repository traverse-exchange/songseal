/**
 * Renders branding verification sheets into /opt/cursor/artifacts (dev-only).
 */
import sharp from "sharp";
import { readFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const artifacts = "/opt/cursor/artifacts";
const generated = path.join(root, "branding", "generated");
const master = path.join(root, "branding", "master");

await mkdir(artifacts, { recursive: true });

const logo = await readFile(path.join(master, "songseal-logo.svg"));
const tray = await readFile(path.join(master, "songseal-tray.svg"));

const paletteSheet = await sharp({
  create: { width: 1400, height: 900, channels: 4, background: "#121214" },
})
  .composite([
    { input: await sharp(logo).resize(520, 520).png().toBuffer(), left: 80, top: 120 },
    {
      input: await sharp({
        create: { width: 280, height: 120, channels: 4, background: "#BAFF00" },
      })
        .png()
        .toBuffer(),
      left: 760,
      top: 140,
    },
    {
      input: await sharp({
        create: { width: 280, height: 120, channels: 4, background: "#121214" },
      })
        .png()
        .toBuffer(),
      left: 760,
      top: 290,
    },
    {
      input: await sharp({
        create: { width: 280, height: 120, channels: 4, background: "#F5F5F5" },
      })
        .png()
        .toBuffer(),
      left: 760,
      top: 440,
    },
  ])
  .png()
  .toBuffer();

await sharp(paletteSheet).toFile(path.join(artifacts, "branding-master-and-palette.png"));

async function tile(iconBuf, label, size) {
  const zoom = size * 8;
  const actual = await sharp(iconBuf).resize(size, size, { kernel: sharp.kernel.nearest }).png().toBuffer();
  const dark = await sharp(actual).extend({ top: 24, bottom: 8, left: 8, right: 8, background: "#121214" }).png().toBuffer();
  const light = await sharp(actual).extend({ top: 24, bottom: 8, left: 8, right: 8, background: "#F5F5F5" }).png().toBuffer();
  const darkZoom = await sharp(actual)
    .resize(zoom, zoom, { kernel: sharp.kernel.nearest })
    .extend({ top: 24, bottom: 8, left: 8, right: 8, background: "#121214" })
    .png()
    .toBuffer();
  const lightZoom = await sharp(actual)
    .resize(zoom, zoom, { kernel: sharp.kernel.nearest })
    .extend({ top: 24, bottom: 8, left: 8, right: 8, background: "#F5F5F5" })
    .png()
    .toBuffer();
  return { label, dark, light, darkZoom, lightZoom };
}

const faviconOpt = await readFile(path.join(master, "songseal-favicon-opt.svg"));
const app16 = await sharp(faviconOpt).resize(16, 16).png().toBuffer();
const app32 = await sharp(logo).resize(32, 32).png().toBuffer();
const tray16 = await sharp(tray).resize(16, 16).png().toBuffer();
const tray32 = await sharp(tray).resize(32, 32).png().toBuffer();

const tiles = [];
for (const [buf, name] of [
  [app16, "Full-color 16×16"],
  [app32, "Full-color 32×32"],
  [tray16, "Tray mono 16×16"],
  [tray32, "Tray mono 32×32"],
]) {
  for (const size of [16, 32]) {
    if (size === 16 && name.includes("32")) continue;
    if (size === 32 && name.includes("16")) continue;
    tiles.push(await tile(buf, name, size));
  }
}

// Simpler contact sheet layout
const cellW = 160;
const cellH = 160;
const sheetW = cellW * 4 + 40;
const sheetH = cellH * 4 + 80;
const composites = [];
let row = 0;
for (const entry of tiles) {
  const imgs = [entry.dark, entry.light, entry.darkZoom, entry.lightZoom];
  imgs.forEach((img, col) => {
    composites.push({ input: img, left: 20 + col * cellW, top: 40 + row * cellH });
  });
  row += 1;
}

await sharp({
  create: { width: sheetW, height: sheetH, channels: 4, background: "#2a2a30" },
})
  .composite(composites)
  .png()
  .toFile(path.join(artifacts, "branding-legibility-contact-sheet.png"));

console.log("Verification renders written to", artifacts);