// Works through the app as a person would, across full restarts, in a packaged or installed build.
// Usage: SONGSEAL_PACKAGED_EXECUTABLE=... node scripts/installed-app-checks.mjs [--exchange DIRECTORY]
// With --exchange it leaves a sealed song for another computer and opens any that are already there.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { _electron as electron } from "playwright";

const executablePath = process.env.SONGSEAL_PACKAGED_EXECUTABLE;
assert.ok(executablePath, "Set SONGSEAL_PACKAGED_EXECUTABLE");
const exchangeArgument = process.argv.indexOf("--exchange");
const exchange = exchangeArgument > 0 ? process.argv[exchangeArgument + 1] : null;
const MESSAGE = "Grüße, 日本語, مرحبا, 👩‍👩‍👧‍👦\nsecond line\ttab — end";
const PASSWORD = "QA pässwörd 🔑 2026";
const MASTER = "QA-only-master-passphrase";
const work = fs.mkdtempSync(path.join(os.tmpdir(), "songseal-checks-"));
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const results = {};
const errors = [];

/** Types into the real save dialog, as a person would. An empty path presses Escape. */
async function useNativeDialog(filePath) {
  const settle = () => new Promise((resolve) => setTimeout(resolve, 1000));
  const run = (command, args, env = {}) => {
    const { status, stdout, stderr, error } = spawnSync(command, args, { encoding: "utf8", timeout: 60_000, env: { ...process.env, ...env } });
    if (status !== 0) throw new Error(`Save dialog: ${error ?? stderr}\n${stdout}`);
  };
  if (process.platform === "linux") {
    const id = spawnSync("xdotool", ["search", "--sync", "--onlyvisible", "--name", "^Save encoded WAV$"], { encoding: "utf8", timeout: 60_000 }).stdout.trim().split("\n")[0];
    assert.ok(id, "the save dialog did not open");
    await settle();
    run("xdotool", ["windowfocus", "--sync", id]);
    if (!filePath) return run("xdotool", ["key", "Escape"]);
    run("xdotool", ["key", "ctrl+a"]);
    run("xdotool", ["type", "--delay", "20", filePath]);
    await settle();
    // Return needs a window manager, which test machines lack, so click Save in the bottom corner.
    const [, width, height] = /WIDTH=(\d+)\nHEIGHT=(\d+)/.exec(
      spawnSync("xdotool", ["getwindowgeometry", "--shell", id], { encoding: "utf8" }).stdout);
    run("xdotool", ["mousemove", "--window", id, String(width - 50), String(height - 24), "click", "1"]);
    await settle();
    if (spawnSync("xdotool", ["search", "--onlyvisible", "--name", "^Save encoded WAV$"]).status !== 0) return;
    throw new Error("the save dialog did not close");
  }
  run("powershell", ["-NoProfile", "-Command", `
    $ErrorActionPreference = "Stop"
    $shell = New-Object -ComObject WScript.Shell
    $found = $false
    foreach ($attempt in 1..60) { if ($shell.AppActivate("Save encoded WAV")) { $found = $true; break }; Start-Sleep -Milliseconds 500 }
    if (-not $found) { throw "the save dialog did not open" }
    Start-Sleep -Seconds 1
    if ($env:SAVE_AS) { $shell.SendKeys("^a"); $shell.SendKeys($env:SAVE_AS); $shell.SendKeys("{ENTER}") } else { $shell.SendKeys("{ESC}") }
  `], { SAVE_AS: filePath.replace(/[+^%~(){}[\]]/g, "{$&}") });
}

async function launch(profile) {
  const app = await electron.launch({
    executablePath,
    args: [`--user-data-dir=${path.join(work, profile)}`],
    chromiumSandbox: true,
    timeout: 60_000,
  });
  const page = await app.firstWindow();
  await page.waitForURL(/^file:/, { timeout: 60_000 });
  page.on("pageerror", (error) => errors.push(error.message));
  const status = (id, pattern) =>
    page.waitForFunction(
      ([element, source]) => new RegExp(source).test(document.getElementById(element).textContent),
      [id, pattern.source],
      { timeout: 120_000 },
    ).catch(async () => {
      throw new Error(`#${id} says "${await page.locator(`#${id}`).textContent()}", expected ${pattern}`);
    });
  await page.locator("#tab-encrypt").waitFor({ state: "visible" });
  return {
    app,
    page,
    status,
    async load(file) {
      await page.locator("#tab-encrypt").click();
      await page.locator("#encrypt-file").setInputFiles(file);
      await status("encrypt-status", /^Song ready/);
    },
    /** Answers the save dialog with this path, or cancels it. */
    answerDialog: (filePath) =>
      app.evaluate(({ dialog }, target) => {
        dialog.showSaveDialog = async () => (target ? { canceled: false, filePath: target } : { canceled: true });
      }, filePath),
    async seal(outcome, whenDialogOpens = () => {}) {
      await page.locator("#encrypt-message").fill(MESSAGE);
      await page.locator("#encrypt-password").fill(PASSWORD);
      await page.locator("#encrypt-save").click();
      await whenDialogOpens();
      await page.waitForFunction(() => !document.querySelector("#encrypt-save").disabled, undefined, { timeout: 120_000 });
      await status("encrypt-status", outcome);
    },
    async open(file, password, message) {
      await page.locator("#tab-decrypt").click();
      await page.locator("#decrypt-file").setInputFiles(file);
      await status("decrypt-status", /^WAV loaded/);
      await page.locator("#decrypt-password").fill(password);
      await page.locator("#decrypt-run").click();
      await status("decrypt-status", /^Message recovered|^Could not|^This file/);
      assert.equal(await page.locator("#decrypt-message").evaluate((element) => element.textContent), message, file);
    },
    async vault(button) {
      await page.locator("#tab-vault").click();
      await page.locator("#vault-master").fill(MASTER);
      await page.locator(button).click();
      await status("vault-status", /^Vault unlocked/);
    },
    outboxHashes: () =>
      page.evaluate(async () => {
        const done = (request) => new Promise((resolve, reject) => {
          request.onsuccess = () => resolve(request.result);
          request.onerror = () => reject(request.error);
        });
        const db = await done(indexedDB.open("songseal-messenger-blobs"));
        const songs = await done(db.transaction("outbox").objectStore("outbox").getAll());
        db.close();
        return Promise.all(songs.map(async (song) =>
          Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", song)), (byte) => byte.toString(16).padStart(2, "0")).join("")));
      }),
  };
}

async function check(name, run) {
  const started = Date.now();
  await run();
  results[name] = "pass";
  console.log(`pass  ${name}  (${((Date.now() - started) / 1000).toFixed(1)} s)`);
}

let session;
try {
  session = await launch("main");
  const sealed = path.join(work, "sealed.wav");

  for (const type of ["wav", "mp3", "flac", "ogg", "m4a"]) {
    await check(`import ${type}, seal and read back`, async () => {
      const file = path.join(work, `from-${type}.wav`);
      await session.load(`tests/fixtures/import/tone.${type}`);
      await session.answerDialog(file);
      await session.seal(/^Encrypted WAV saved/);
      await session.open(file, PASSWORD, MESSAGE);
    });
  }

  await check("preview plays the original and the sealed song", async () => {
    const { page } = session;
    await page.locator("#tab-encrypt").click();
    for (const which of ["#play-original", "#play-encoded"]) {
      await page.locator(which).click();
      const length = await page.evaluate(() => new Promise((resolve) => {
        const player = document.querySelector("#audio-player");
        if (player.readyState > 0) resolve(player.duration);
        else player.addEventListener("loadedmetadata", () => resolve(player.duration), { once: true });
      }));
      assert.ok(Math.abs(length - 3) < 0.2, `${which} lasts ${length} s`);
    }
  });

  await check("cancelling the save writes nothing, and trying again works", async () => {
    await session.answerDialog(null);
    await session.seal(/^Encryption cancelled/);
    assert.equal(fs.existsSync(sealed), false);
    await session.answerDialog(sealed);
    await session.seal(/^Encrypted WAV saved/);
  });

  await check("replacing a file, and refusing to replace the original song", async () => {
    const before = sha256(fs.readFileSync(sealed));
    await session.seal(/^Encrypted WAV saved/);
    assert.notEqual(sha256(fs.readFileSync(sealed)), before);
    const original = path.join(work, "original.wav");
    fs.copyFileSync("tests/fixtures/import/tone.wav", original);
    await session.load(original);
    await session.answerDialog(original);
    await session.seal(/original song/);
    assert.equal(sha256(fs.readFileSync(original)), sha256(fs.readFileSync("tests/fixtures/import/tone.wav")));
    await session.answerDialog(path.join(work, "no-such-folder", "song.wav"));
    await session.seal(/folder is no longer there/);
  });

  await check("the main process refuses other pages and malformed save requests", async () => {
    const answer = await session.app.evaluate(async ({ app, BrowserWindow }) => {
      const preload = `${app.getAppPath()}/dist-electron/preload.js`;
      const other = new BrowserWindow({ show: false, webPreferences: { preload, sandbox: true, contextIsolation: true } });
      try {
        await other.loadURL("about:blank");
        return await other.webContents.executeJavaScript(
          'songsealDesktop.saveWavFile("a.wav", new ArrayBuffer(100)).then(() => "accepted", (error) => error.message)');
      } finally {
        other.destroy();
      }
    });
    assert.match(answer, /unknown page/);
    const refused = await session.page.evaluate(async () => {
      const attempts = [["a.wav", new Uint8Array(100).buffer], [{}, new Uint8Array(0).buffer]];
      return Promise.all(attempts.map((args) => window.songsealDesktop.saveWavFile(...args).then(() => false, () => true)));
    });
    assert.deepEqual(refused, [true, true]);
  });

  for (const { formatVersion, wavFile, password, message } of JSON.parse(fs.readFileSync("spec/fixtures/manifest.json", "utf8")).fixtures) {
    await check(`open a v${formatVersion} song`, () => session.open(`spec/fixtures/${wavFile}`, password, message));
  }

  await check("a ten-minute song keeps the window responsive", async () => {
    const frames = 44_100 * 600;
    const data = Buffer.alloc(44 + frames * 4);
    fs.readFileSync("tests/fixtures/import/tone.wav").copy(data, 0, 0, 12);
    data.writeUInt32LE(data.length - 8, 4);
    data.write("fmt ", 12, "latin1");
    [[16, 16, 4], [1, 20, 2], [2, 22, 2], [44_100, 24, 4], [176_400, 28, 4], [4, 32, 2], [16, 34, 2]]
      .forEach(([value, at, size]) => data.writeUIntLE(value, at, size));
    data.write("data", 36, "latin1");
    data.writeUInt32LE(frames * 4, 40);
    for (let i = 0; i < frames * 2; i++) data.writeInt16LE(Math.round(Math.sin(i / 20) * 6000), 44 + i * 2);
    const song = path.join(work, "long.wav");
    const out = path.join(work, "long-sealed.wav");
    fs.writeFileSync(song, data);
    const { page } = session;
    await page.evaluate(() => {
      window.longestGap = 0;
      let last = performance.now();
      setInterval(() => {
        window.longestGap = Math.max(window.longestGap, performance.now() - last);
        last = performance.now();
      }, 10);
    });
    const gap = async (step) => {
      const value = await page.evaluate(() => { const value = window.longestGap; window.longestGap = 0; return Math.round(value); });
      results[`longest pause, ms: ${step}`] = value;
      return value;
    };
    await session.load(song);
    await gap("loading ten minutes");
    await session.answerDialog(out);
    await session.seal(/^Encrypted WAV saved/);
    await gap("sealing and saving ten minutes");
    await session.open(out, PASSWORD, MESSAGE);
    // Decryption used to run on the window itself and froze it for the whole time.
    assert.ok((await gap("opening ten minutes")) < 3000);
  });

  if (process.platform !== "darwin") {
    // A fresh start, because the checks above replaced the dialog in this one.
    await session.app.close();
    session = await launch("main");
    await session.load("tests/fixtures/import/tone.mp3");
    await check("the real save dialog: cancel, then save", async () => {
      const file = path.join(work, "typed-by-hand.wav");
      await session.seal(/^Encryption cancelled/, () => useNativeDialog(""));
      await session.seal(/^Encrypted WAV saved/, () => useNativeDialog(file));
      await session.open(file, PASSWORD, MESSAGE);
    });
  }

  let tracked;
  await check("vault, contact and Outbox", async () => {
    const { page } = session;
    await session.vault("#vault-create");
    await page.locator("#vault-label").fill("Restart check");
    await page.locator("#vault-password").fill(PASSWORD);
    await page.locator("#vault-form button[type=submit]").click();
    await page.locator("#vault-list").getByText("Restart check", { exact: true }).waitFor();
    assert.equal(await page.locator("#history-opt-in").isChecked(), false, "history must start off");
    await session.load("tests/fixtures/import/tone.flac");
    await page.locator("#encrypt-track-outbox").check();
    const file = path.join(work, "tracked.wav");
    await session.answerDialog(file);
    await session.seal(/^Encrypted WAV saved/);
    tracked = sha256(fs.readFileSync(file));
    assert.deepEqual(await session.outboxHashes(), [tracked]);
  });

  await check("quit, restart, and find the vault, Outbox and saved song intact", async () => {
    await session.app.close();
    session = await launch("main");
    assert.equal(await session.page.locator("#vault-list").getByText("Restart check").count(), 0, "locked after restart");
    await session.vault("#vault-unlock");
    await session.page.locator("#vault-list").getByText("Restart check", { exact: true }).waitFor();
    assert.deepEqual(await session.outboxHashes(), [tracked]);
    await session.open(sealed, PASSWORD, MESSAGE);
    await session.page.locator("#tab-vault").click();
    await session.page.locator("#vault-lock").click();
    assert.equal(await session.page.locator("#decrypt-message").evaluate((element) => element.textContent), "", "locking clears recovered text");
  });

  await check("a clean profile opens the song with only the password", async () => {
    await session.app.close();
    session = await launch("clean");
    assert.deepEqual(await session.page.evaluate(async () => (await indexedDB.databases()).map(({ name }) => name).filter((name) => /outbox|blobs/.test(name))), []);
    await session.open(sealed, PASSWORD, MESSAGE);
    await session.page.locator("#decrypt-password").fill("wrong password");
    await session.page.locator("#decrypt-run").click();
    await session.status("decrypt-status", /^Could not decrypt/);
  });

  if (exchange) {
    const mine = `${process.platform}-${process.arch}`;
    for (const name of fs.existsSync(exchange) ? fs.readdirSync(exchange).filter((entry) => entry.endsWith(".json")) : []) {
      const from = JSON.parse(fs.readFileSync(path.join(exchange, name), "utf8"));
      if (from.system === mine) continue;
      await check(`open a song sealed on ${from.system}`, async () => {
        const file = path.join(exchange, `${from.system}.wav`);
        assert.equal(sha256(fs.readFileSync(file)), from.sha256);
        await session.open(file, from.password, Buffer.from(from.messageUtf8Hex, "hex").toString("utf8"));
      });
    }
    fs.mkdirSync(exchange, { recursive: true });
    fs.copyFileSync(sealed, path.join(exchange, `${mine}.wav`));
    fs.writeFileSync(path.join(exchange, `${mine}.json`), JSON.stringify({
      system: mine, sha256: sha256(fs.readFileSync(sealed)), password: PASSWORD, messageUtf8Hex: Buffer.from(MESSAGE, "utf8").toString("hex"),
    }, null, 2));
  }

  assert.deepEqual(errors, []);
  console.log(JSON.stringify(results, null, 2));
} finally {
  await session?.app.close().catch(() => {});
  fs.rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}
