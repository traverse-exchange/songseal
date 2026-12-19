/**
 * Regenerates Songseal branding assets from branding/master SVGs (dev-only; requires sharp).
 * No network access at runtime.
 */
import sharp from "sharp";
import { readFile, mkdir, copyFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(scriptDir, "..", "..");
const brandingDir = path.join(root, "branding");
const masterDir = path.join(brandingDir, "master");
const generatedDir = path.join(brandingDir, "generated");

const masters = {
  app: path.join(masterDir, "songseal-logo.svg"),
  fullBleed: path.join(masterDir, "songseal-logo-fullbleed.svg"),
  mark: path.join(masterDir, "songseal-mark.svg"),
  tray: path.join(masterDir, "songseal-tray.svg"),
};

/** Rasterize `currentColor` tray template with an explicit foreground color. */
function traySvgWithColor(svgBuffer, color) {
  const svg = svgBuffer.toString("utf8");
  if (svg.includes('style="color:')) {
    return Buffer.from(svg.replace(/style="color:[^"]*"/, `style="color:${color}"`));
  }
  return Buffer.from(svg.replace(/<svg([^>]*)>/, `<svg$1 style="color:${color}">`));
}

const pngSizes = [16, 32, 48, 64, 128, 256, 512, 1024];
const icoSizes = [16, 32, 48, 64, 128, 256];

const androidSizes = {
  mdpi: 48,
  hdpi: 72,
  xhdpi: 96,
  xxhdpi: 144,
  xxxhdpi: 192,
};

async function readSvg(key) {
  return readFile(masters[key]);
}

function pngFromSvg(svg, size) {
  return sharp(svg).resize(size, size).png();
}

async function writePngSet(svg, outDir, prefix = "") {
  await mkdir(outDir, { recursive: true });
  const buffers = new Map();
  for (const size of pngSizes) {
    const buf = await pngFromSvg(svg, size).toBuffer();
    buffers.set(size, buf);
    const name = prefix ? `${prefix}-${size}.png` : `${size}x${size}.png`;
    await sharp(buf).toFile(path.join(outDir, name));
  }
  return buffers;
}

/** Minimal ICO writer (PNG-embedded). */
async function writeIco(pngBuffersBySize, outPath) {
  const entries = [];
  for (const size of icoSizes) {
    const png = pngBuffersBySize.get(size);
    if (!png) continue;
    entries.push({ size, png });
  }
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(entries.length, 4);

  const dirSize = 16 * entries.length;
  let offset = 6 + dirSize;
  const dir = Buffer.alloc(dirSize);
  const dataChunks = [];

  entries.forEach((entry, index) => {
    const { size, png } = entry;
    const o = index * 16;
    dir.writeUInt8(size >= 256 ? 0 : size, o);
    dir.writeUInt8(size >= 256 ? 0 : size, o + 1);
    dir.writeUInt8(0, o + 2);
    dir.writeUInt8(0, o + 3);
    dir.writeUInt16LE(1, o + 4);
    dir.writeUInt16LE(32, o + 6);
    dir.writeUInt32LE(png.length, o + 8);
    dir.writeUInt32LE(offset, o + 12);
    dataChunks.push(png);
    offset += png.length;
  });

  await writeFile(outPath, Buffer.concat([header, dir, ...dataChunks]));
}

/** ICNS writer with embedded PNG payloads (ic07/ic08/ic09/ic10/ic11/ic12/ic13/ic14). */
async function writeIcns(pngBuffersBySize, outPath) {
  const typeFor = new Map([
    [16, "icp4"],
    [32, "icp5"],
    [64, "icp6"],
    [128, "ic07"],
    [256, "ic08"],
    [512, "ic09"],
    [1024, "ic10"],
  ]);
  const chunks = [];
  for (const [size, fourcc] of typeFor) {
    const png = pngBuffersBySize.get(size);
    if (!png) continue;
    const header = Buffer.alloc(8);
    header.write(fourcc, 0, 4, "ascii");
    header.writeUInt32BE(8 + png.length, 4);
    chunks.push(header, png);
  }
  const body = Buffer.concat(chunks);
  const fileHeader = Buffer.alloc(8);
  fileHeader.write("icns", 0, 4, "ascii");
  fileHeader.writeUInt32BE(8 + body.length, 4);
  await writeFile(outPath, Buffer.concat([fileHeader, body]));
}

async function splashFromMark(markSvg, size) {
  const markSize = Math.round(size * 0.34);
  const markPng = await sharp(markSvg).resize(markSize, markSize).png().toBuffer();
  return sharp({
    create: {
      width: size,
      height: size,
      channels: 4,
      background: "#121214",
    },
  })
    .composite([{ input: markPng, gravity: "centre" }])
    .png()
    .toBuffer();
}

async function syncElectronBuild(appPng1024, pngDir, trayDir) {
  const buildDir = path.join(root, "build");
  const iconsDir = path.join(buildDir, "icons");
  const buildTrayDir = path.join(buildDir, "tray");
  await mkdir(iconsDir, { recursive: true });
  await mkdir(buildTrayDir, { recursive: true });
  await sharp(appPng1024).toFile(path.join(buildDir, "icon.png"));
  for (const size of pngSizes) {
    await copyFile(path.join(pngDir, `${size}x${size}.png`), path.join(iconsDir, `${size}x${size}.png`));
  }
  for (const name of [
    "tray-16.png",
    "tray-32.png",
    "tray-16@2x.png",
    "tray-32@2x.png",
    "tray-16-light-bg.png",
    "tray-32-light-bg.png",
  ]) {
    const from = path.join(trayDir, name);
    try {
      await copyFile(from, path.join(buildTrayDir, name));
    } catch {
      /* optional light-bg variants */
    }
  }
}

async function syncPublicWeb(appSvg, generatedWebDir) {
  const publicDir = path.join(root, "public");
  await mkdir(publicDir, { recursive: true });

  await copyFile(masters.app, path.join(publicDir, "favicon.svg"));
  await copyFile(masters.mark, path.join(publicDir, "songseal-mark.svg"));

  const favicon16 = await pngFromSvg(appSvg, 16).toBuffer();
  const favicon32 = await pngFromSvg(appSvg, 32).toBuffer();
  await sharp(favicon16).toFile(path.join(publicDir, "favicon-16x16.png"));
  await sharp(favicon32).toFile(path.join(publicDir, "favicon-32x32.png"));
  await sharp(await pngFromSvg(appSvg, 180).toBuffer()).toFile(path.join(publicDir, "apple-touch-icon.png"));
  await sharp(await pngFromSvg(appSvg, 192).toBuffer()).toFile(path.join(publicDir, "icon-192.png"));
  await sharp(await pngFromSvg(appSvg, 512).toBuffer()).toFile(path.join(publicDir, "icon-512.png"));
  await copyFile(
    path.join(generatedWebDir, "icon-maskable-512.png"),
    path.join(publicDir, "icon-maskable-512.png"),
  );

  const manifest = {
    name: "Songseal",
    short_name: "Songseal",
    description: "Hide encrypted messages inside music files. 100% local audio steganography.",
    start_url: "./",
    scope: "./",
    display: "standalone",
    background_color: "#121214",
    theme_color: "#121214",
    icons: [
      { src: "./icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "./icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      {
        src: "./icon-maskable-512.png",
        sizes: "512x512",
        type: "image/png",
        purpose: "maskable",
      },
    ],
  };
  await writeFile(path.join(publicDir, "site.webmanifest"), `${JSON.stringify(manifest, null, 2)}\n`);
}

async function syncAndroid(fullBleedSvg, markSvg) {
  const resRoot = path.join(root, "android", "app", "src", "main", "res");
  await writeFile(
    path.join(resRoot, "values", "ic_launcher_background.xml"),
    `<?xml version="1.0" encoding="utf-8"?>\n<resources>\n    <color name="ic_launcher_background">#121214</color>\n</resources>\n`,
  );

  const bgSvg = Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 108 108"><rect width="108" height="108" fill="#121214"/></svg>`,
  );
  for (const [density, size] of Object.entries(androidSizes)) {
    const dir = path.join(resRoot, `mipmap-${density}`);
    await mkdir(dir, { recursive: true });
    const fgSize = Math.round(size * (72 / 108));
    const fgPad = Math.round((size - fgSize) / 2);
    const fg = await sharp(markSvg).resize(fgSize, fgSize).png().toBuffer();
    const composed = await sharp({
      create: { width: size, height: size, channels: 4, background: "#121214" },
    })
      .composite([{ input: fg, left: fgPad, top: fgPad }])
      .png()
      .toBuffer();
    await sharp(composed).toFile(path.join(dir, "ic_launcher_foreground.png"));
    await sharp(await pngFromSvg(fullBleedSvg, size).toBuffer()).toFile(path.join(dir, "ic_launcher.png"));
    await sharp(await pngFromSvg(fullBleedSvg, size).toBuffer()).toFile(path.join(dir, "ic_launcher_round.png"));
  }

  const splashTargets = [
    ["drawable", 512],
    ["drawable-port-mdpi", 320],
    ["drawable-port-hdpi", 480],
    ["drawable-port-xhdpi", 720],
    ["drawable-port-xxhdpi", 1080],
    ["drawable-port-xxxhdpi", 1440],
    ["drawable-land-mdpi", 480],
    ["drawable-land-hdpi", 800],
    ["drawable-land-xhdpi", 1280],
    ["drawable-land-xxhdpi", 1600],
    ["drawable-land-xxxhdpi", 1920],
  ];
  for (const [folder, px] of splashTargets) {
    const dir = path.join(resRoot, folder);
    await mkdir(dir, { recursive: true });
    const buf = await splashFromMark(markSvg, px);
    await sharp(buf).toFile(path.join(dir, "splash.png"));
  }
}

async function syncIos(fullBleedSvg) {
  const iconDir = path.join(root, "ios", "App", "App", "Assets.xcassets", "AppIcon.appiconset");
  await mkdir(iconDir, { recursive: true });
  await sharp(await pngFromSvg(fullBleedSvg, 1024).toBuffer()).toFile(
    path.join(iconDir, "AppIcon-512@2x.png"),
  );
  const contents = {
    images: [
      {
        filename: "AppIcon-512@2x.png",
        idiom: "universal",
        platform: "ios",
        size: "1024x1024",
      },
    ],
    info: { author: "xcode", version: 1 },
  };
  await writeFile(path.join(iconDir, "Contents.json"), `${JSON.stringify(contents, null, 2)}\n`);

  const splashDir = path.join(root, "ios", "App", "App", "Assets.xcassets", "Splash.imageset");
  await mkdir(splashDir, { recursive: true });
  const markSvg = await readSvg("mark");
  for (const name of ["splash-2732x2732.png", "splash-2732x2732-1.png", "splash-2732x2732-2.png"]) {
    const buf = await splashFromMark(markSvg, 2732);
    await sharp(buf).toFile(path.join(splashDir, name));
  }
}

async function main() {
  const [appSvg, fullBleedSvg, markSvg, traySvg] = await Promise.all([
    readSvg("app"),
    readSvg("fullBleed"),
    readSvg("mark"),
    readSvg("tray"),
  ]);

  const pngDir = path.join(generatedDir, "png");
  const appBuffers = await writePngSet(appSvg, pngDir);
  await writePngSet(fullBleedSvg, path.join(generatedDir, "png-fullbleed"));
  await writePngSet(markSvg, path.join(generatedDir, "png-mark"));

  const maskable512 = await sharp(await readSvg("fullBleed"))
    .resize(512, 512)
    .png()
    .toBuffer();
  await mkdir(path.join(generatedDir, "web"), { recursive: true });
  await sharp(maskable512).toFile(path.join(generatedDir, "web", "icon-maskable-512.png"));

  const trayDir = path.join(generatedDir, "tray");
  await mkdir(trayDir, { recursive: true });
  const trayOnDark = traySvgWithColor(traySvg, "#F5F5F5");
  const trayOnLight = traySvgWithColor(traySvg, "#121214");
  for (const size of [16, 32]) {
    const buf = await pngFromSvg(trayOnDark, size).toBuffer();
    await sharp(buf).toFile(path.join(trayDir, `tray-${size}.png`));
    await sharp(buf).resize(size * 2, size * 2).toFile(path.join(trayDir, `tray-${size}@2x.png`));
    const lightBuf = await pngFromSvg(trayOnLight, size).toBuffer();
    await sharp(lightBuf).toFile(path.join(trayDir, `tray-${size}-light-bg.png`));
  }

  const favBuffers = new Map(appBuffers);

  await mkdir(path.join(generatedDir, "windows"), { recursive: true });
  await writeIco(favBuffers, path.join(generatedDir, "windows", "songseal.ico"));
  await mkdir(path.join(generatedDir, "macos"), { recursive: true });
  await writeIcns(appBuffers, path.join(generatedDir, "macos", "songseal.icns"));

  const linuxDir = path.join(generatedDir, "linux", "hicolor");
  for (const size of [16, 32, 48, 64, 128, 256, 512]) {
    const dir = path.join(linuxDir, `${size}x${size}`, "apps");
    await mkdir(dir, { recursive: true });
    await copyFile(path.join(pngDir, `${size}x${size}.png`), path.join(dir, "songseal.png"));
  }

  await mkdir(path.join(generatedDir, "android"), { recursive: true });
  await mkdir(path.join(generatedDir, "ios"), { recursive: true });
  await copyFile(masters.fullBleed, path.join(generatedDir, "ios", "AppIcon-1024.svg"));

  await writeIco(favBuffers, path.join(generatedDir, "web", "favicon.ico"));
  await syncElectronBuild(appBuffers.get(1024), pngDir, trayDir);
  await copyFile(path.join(generatedDir, "web", "favicon.ico"), path.join(root, "public", "favicon.ico"));
  await syncPublicWeb(appSvg, path.join(generatedDir, "web"));
  await syncAndroid(fullBleedSvg, markSvg);
  await syncIos(fullBleedSvg);

  console.log("Songseal branding assets regenerated under branding/generated/ and synced to app targets.");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});