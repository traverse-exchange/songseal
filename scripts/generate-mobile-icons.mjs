/**
 * Copies Songseal icons from build/icon.png into Capacitor Android mipmaps and iOS AppIcon.
 * Run after `npm run icons`.
 */
import sharp from "sharp";
import { access, mkdir, copyFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.join(root, "..");
const sourceIcon = path.join(projectRoot, "build", "icon.png");

const androidSizes = {
  mdpi: 48,
  hdpi: 72,
  xhdpi: 96,
  xxhdpi: 144,
  xxxhdpi: 192,
};

async function fileExists(p) {
  try {
    await access(p);
    return true;
  } catch {
    return false;
  }
}

const iconSource = (await fileExists(sourceIcon))
  ? sourceIcon
  : path.join(projectRoot, "build", "icons", "1024x1024.png");

if (!(await fileExists(iconSource))) {
  console.error("Missing build/icon.png — run `npm run icons` first.");
  process.exit(1);
}

for (const [density, size] of Object.entries(androidSizes)) {
  const dir = path.join(projectRoot, "android", "app", "src", "main", "res", `mipmap-${density}`);
  await mkdir(dir, { recursive: true });
  const buf = await sharp(iconSource).resize(size, size).png().toBuffer();
  await sharp(buf).toFile(path.join(dir, "ic_launcher.png"));
  await sharp(buf).toFile(path.join(dir, "ic_launcher_round.png"));
  await sharp(buf).toFile(path.join(dir, "ic_launcher_foreground.png"));
}

const iosIconDir = path.join(
  projectRoot,
  "ios",
  "App",
  "App",
  "Assets.xcassets",
  "AppIcon.appiconset",
);
await mkdir(iosIconDir, { recursive: true });
await sharp(iconSource)
  .resize(1024, 1024)
  .png()
  .toFile(path.join(iosIconDir, "AppIcon-512@2x.png"));

console.log("Mobile launcher icons updated (android mipmaps + iOS AppIcon).");