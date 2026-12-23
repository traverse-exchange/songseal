// Writes the licence notices for third-party code and data bundled into the app.
// Vite copies public/ into dist/, so the desktop, mobile and web builds all carry the file.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { LIBRARIES_FILE } from "./android-libraries.mjs";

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

// Every Android library group that uses the Apache License 2.0.
const APACHE_GROUPS = [/^androidx\./, /^com\.google\.guava$/, /^org\.apache\.cordova$/, /^org\.jetbrains(\.kotlinx?)?$/, /^org\.jspecify$/];

function mobileSection() {
  const apache = [];
  for (const library of readFileSync(LIBRARIES_FILE, "utf8").trim().split(/\r?\n/)) {
    const [group] = library.split(":");
    if (APACHE_GROUPS.some(pattern => pattern.test(group))) apache.push(library);
    else if (group !== "io.ionic.libs") throw new Error(`No licence recorded for ${library}`);
  }
  const text = name => readFileSync(join("vendor/licences", name), "utf8").replace(/\r\n/g, "\n").trim();
  return `The phone apps also include Capacitor for Android and iOS, under the same
licence as @capacitor/core above, and the libraries below.

Ionic filesystem libraries for Android and iOS (MIT)

${text("ionic-filesystem-MIT.txt")}

Apache Cordova, in both phone apps (Apache License 2.0)

Apache Cordova
Copyright 2015-2020 The Apache Software Foundation (Android)
Copyright 2012 The Apache Software Foundation (iOS)

This product includes software developed at
The Apache Software Foundation (http://www.apache.org/).

Libraries in the Android app (Apache License 2.0)

${apache.join("\n")}

${text("Apache-2.0.txt")}`;
}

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
  sections.push(`${rule}\nPhone apps\n${rule}\n\n${mobileSection()}`);
  return `Songseal includes the third-party software, fonts and data listed below.
The desktop app also includes Electron and Chromium, whose notices are in
LICENSE.electron.txt and LICENSES.chromium.html where the installer provides them.

${sections.join("\n\n")}\n`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) writeFileSync(NOTICES_FILE, renderNotices());
