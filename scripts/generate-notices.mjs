// Writes the licence notices for third-party code and data bundled into the app.
// Vite copies public/ into dist/, so the desktop, mobile and web builds all carry the file.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const NOTICES_FILE = "public/THIRD_PARTY_NOTICES.txt";

// Everything the web bundle takes from node_modules.
export const BUNDLED_PACKAGES = [
  "@capacitor/core",
  "@capacitor/filesystem",
  "@capacitor/share",
  "@capacitor/synapse",
  "@fontsource/fraunces",
  "@fontsource/outfit",
  "qrcode-generator",
];

const MIT = `Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.`;

// Packages that name their licence in the source but publish no licence file.
const WITHOUT_LICENCE_FILE = {
  "qrcode-generator": `Copyright (c) 2009 Kazuhiko Arase\n\n${MIT}`,
};

function licenceText(name, directory) {
  const file = ["LICENSE", "LICENSE.md", "LICENSE.txt"].map(f => join(directory, f)).find(existsSync);
  if (file) return readFileSync(file, "utf8").replace(/\r\n/g, "\n").trim();
  if (WITHOUT_LICENCE_FILE[name]) return WITHOUT_LICENCE_FILE[name];
  throw new Error(`No licence text for ${name}`);
}

export function renderNotices() {
  const rule = "=".repeat(78);
  const sections = BUNDLED_PACKAGES.map(name => {
    const directory = join("node_modules", name);
    const { version, license } = JSON.parse(readFileSync(join(directory, "package.json"), "utf8"));
    return `${rule}\n${name} ${version} (${license})\n${rule}\n\n${licenceText(name, directory)}`;
  });
  sections.push(`${rule}\nEFF large wordlist (CC BY 3.0 US)\n${rule}\n
Joseph Bonneau / Electronic Frontier Foundation
https://www.eff.org/deeplinks/2016/07/new-wordlists-random-passphrases
https://creativecommons.org/licenses/by/3.0/us/`);
  return `Songseal includes the third-party software, fonts and data listed below.
The desktop app also includes Electron and Chromium, whose notices are in
LICENSE.electron.txt and LICENSES.chromium.html where the installer provides them.

${sections.join("\n\n")}\n`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) writeFileSync(NOTICES_FILE, renderNotices());
