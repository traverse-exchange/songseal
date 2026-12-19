/**
 * Renders branding verification sheets into /opt/cursor/artifacts (dev-only).
 */
import sharp from "sharp";
import { readFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const artifacts = "/opt/cursor/artifacts";
const reference = path.join(root, "branding", "reference");
const master = path.join(root, "branding", "master");

function traySvgWithColor(svgBuffer, color) {
  const svg = svgBuffer.toString("utf8");
  return Buffer.from(svg.replace(/<svg([^>]*)>/, `<svg$1 style="color:${color}">`));
}

async function padIcon(buf, size, bg, zoom = 1) {
  const raster =
    zoom === 1
      ? buf
      : await sharp(buf).resize(size * zoom, size * zoom, { kernel: sharp.kernel.nearest }).png().toBuffer();
  return sharp(raster)
    .extend({ top: 20, bottom: 12, left: 12, right: 12, background: bg })
    .png()
    .toBuffer();
}

await mkdir(artifacts, { recursive: true });

const approvedJpg = await readFile(path.join(reference, "songseal-approved-logo.jpg"));
const logoSvg = await readFile(path.join(master, "songseal-logo.svg"));
const traySvg = await readFile(path.join(master, "songseal-tray.svg"));

const approvedPng = await sharp(approvedJpg).resize(512, 512).png().toBuffer();
const tracedPng = await sharp(logoSvg).resize(512, 512).png().toBuffer();

const comparison = await sharp({
  create: { width: 1120, height: 600, channels: 4, background: "#121214" },
})
  .composite([
    { input: approvedPng, left: 40, top: 44 },
    { input: tracedPng, left: 580, top: 44 },
  ])
  .png()
  .toBuffer();

await sharp(comparison).toFile(path.join(artifacts, "branding-reference-vs-traced.png"));

const paletteSheet = await sharp({
  create: { width: 1400, height: 900, channels: 4, background: "#121214" },
})
  .composite([
    { input: tracedPng, left: 80, top: 120 },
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
  .toFile(path.join(artifacts, "branding-master-and-palette.png"));

const rows = [];
for (const size of [16, 32]) {
  const approved = await sharp(approvedJpg).resize(size, size).png().toBuffer();
  const traced = await sharp(logoSvg).resize(size, size).png().toBuffer();
  const trayDark = await sharp(traySvgWithColor(traySvg, "#F5F5F5"))
    .resize(size, size)
    .png()
    .toBuffer();
  const trayLight = await sharp(traySvgWithColor(traySvg, "#121214"))
    .resize(size, size)
    .png()
    .toBuffer();

  for (const [label, buf] of [
    ["Approved JPG", approved],
    ["Traced logo SVG", traced],
    ["Tray (dark bg)", trayDark],
    ["Tray (light bg)", trayLight],
  ]) {
    rows.push({
      label: `${label} @${size}px`,
      dark: await padIcon(buf, size, "#121214", 1),
      light: await padIcon(buf, size, "#F5F5F5", 1),
      darkZoom: await padIcon(buf, size, "#121214", 8),
      lightZoom: await padIcon(buf, size, "#F5F5F5", 8),
    });
  }
}

const cellW = 156;
const cellH = 156;
const sheetW = cellW * 4 + 48;
const sheetH = cellH * rows.length + 48;

const composites = [];
rows.forEach((entry, row) => {
  const imgs = [entry.dark, entry.light, entry.darkZoom, entry.lightZoom];
  imgs.forEach((img, col) => {
    composites.push({ input: img, left: 24 + col * cellW, top: 24 + row * cellH });
  });
});

await sharp({
  create: { width: sheetW, height: sheetH, channels: 4, background: "#2a2a30" },
})
  .composite(composites)
  .png()
  .toFile(path.join(artifacts, "branding-legibility-contact-sheet.png"));

console.log("Verification renders written to", artifacts);