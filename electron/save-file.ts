import { randomBytes } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

/** Matches the longest song Songseal can seal: 158,760,000 samples, plus a WAV header. */
export const MAX_SAVED_WAV_BYTES = 158_760_000 * 2 + 44;

export interface SaveRequest {
  name: string;
  bytes: Uint8Array;
}

function shorten(text: string, maxBytes: number): string {
  let short = "";
  let size = 0;
  for (const character of text) {
    size += Buffer.byteLength(character);
    if (size > maxBytes) break;
    short += character;
  }
  return short;
}

/** Checks what the page sent before any of it reaches the file system. */
export function parseSaveRequest(name: unknown, bytes: unknown): SaveRequest {
  if (typeof name !== "string" || !(bytes instanceof Uint8Array)) {
    throw new Error("The save request was not valid.");
  }
  const header = Buffer.from(bytes.buffer, bytes.byteOffset, Math.min(bytes.byteLength, 12)).toString("latin1");
  if (bytes.byteLength < 44 || !header.startsWith("RIFF") || !header.endsWith("WAVE")) {
    throw new Error("Only WAV audio can be saved.");
  }
  if (bytes.byteLength > MAX_SAVED_WAV_BYTES) throw new Error("This WAV is too large to save.");
  // Only a file name: the folder is always the user's choice in the dialog.
  const base = path.win32
    .basename(name)
    // These turn text around, which can make a name look like another one.
    .replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, "")
    .replace(/[\u0000-\u001f<>:"/\\|?*]/g, "-")
    .replace(/^[. ]+|[. ]+$/g, "");
  // File systems allow 255 bytes, not characters.
  const stem = shorten(base.replace(/\.wav$/i, ""), 240) || "song";
  return { name: `${stem}.wav`, bytes };
}

/** Songs the user has opened, by place and by identity, so one is still known after a rename. */
const originals = new Set<string>();

async function namesFor(file: string): Promise<string[]> {
  const place = await fs.realpath(file);
  const { dev, ino, birthtimeNs } = await fs.stat(place, { bigint: true });
  return [`path ${place}`, `file ${dev} ${ino} ${birthtimeNs}`];
}

/** From now on, saving over this file is refused. */
export async function protectOriginal(file: string): Promise<void> {
  for (const name of await namesFor(file).catch(() => [])) originals.add(name);
}

async function isOriginal(file: string): Promise<boolean> {
  return (await namesFor(file)).some((name) => originals.has(name));
}

function describe(error: unknown): string {
  switch ((error as NodeJS.ErrnoException).code) {
    case "ENOSPC":
    case "EDQUOT":
      return "There is not enough free space there.";
    case "EACCES":
    case "EPERM":
    case "EROFS":
      return "Songseal is not allowed to write there, or the file is read-only.";
    case "EBUSY":
      return "Another app is using that file.";
    case "ENOENT":
      return "That folder is no longer there.";
    default:
      return "The disk reported a problem.";
  }
}

/** Antivirus and players can hold a file open for a moment on Windows. */
async function renameOver(from: string, to: string): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      await fs.rename(from, to);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? "";
      if (process.platform !== "win32" || attempt === 5 || !["EPERM", "EACCES", "EBUSY"].includes(code)) throw error;
      await new Promise((resolve) => setTimeout(resolve, attempt * 100));
    }
  }
}

/** Gives a new file its name, and fails if another file has taken that name in the meantime. */
async function nameNewFile(from: string, to: string): Promise<void> {
  const appeared = new SaveError(
    "Another file with that name has just appeared there. Save again to choose what to do.",
  );
  if (await fs.stat(to).catch(() => null)) throw appeared;
  try {
    await fs.link(from, to);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") throw appeared;
    // Memory sticks and some network drives cannot link.
    await renameOver(from, to);
    return;
  }
  // The song is saved by now, so a leftover copy must not be reported as a failure.
  await fs.rm(from, { force: true }).catch(() => {});
}

/**
 * Writes the whole song beside the destination, then swaps it in. A full disk, a refused write or
 * a crash part-way leaves any file already there as it was. A file in a folder that refuses new
 * files is not replaced, because that could not be done safely.
 */
export async function saveSong(chosenPath: string, bytes: Uint8Array): Promise<void> {
  let temporary = "";
  try {
    // Follow a link to the real file, so the link itself is not replaced.
    const target = await fs.realpath(chosenPath).catch(() => chosenPath);
    if ((await fs.lstat(target).catch(() => null))?.isSymbolicLink()) {
      throw new SaveError("That is a link to a missing file. Choose another name.");
    }
    const existing = await fs.stat(target).catch(() => null);
    if (existing) {
      if (await isOriginal(target)) {
        throw new SaveError("That is your original song. Choose another name so it is not replaced.");
      }
      if (!existing.isFile()) throw new SaveError("That is not a file. Choose another name.");
      // Swapping would otherwise succeed on a file the user has marked read-only.
      await fs.access(target, fs.constants.W_OK);
    }
    // The name says nothing about Songseal, in case a crash leaves it behind.
    temporary = path.join(path.dirname(target), `.${randomBytes(8).toString("hex")}.tmp`);
    const file = await fs.open(temporary, "wx", existing ? existing.mode & 0o777 : 0o666);
    try {
      await file.writeFile(bytes);
      await file.sync();
    } finally {
      await file.close();
    }
    if (existing) await fs.chmod(temporary, existing.mode & 0o777);
    if (existing) await renameOver(temporary, target);
    else await nameNewFile(temporary, target);
    // An original that used to have this name is gone, and this is the user's own sealed song.
    originals.delete(`path ${await fs.realpath(target).catch(() => target)}`);
  } catch (error) {
    if (temporary) await fs.rm(temporary, { force: true }).catch(() => {});
    if (error instanceof SaveError) throw error;
    throw new SaveError(`Could not save the song. ${describe(error)} Any file already there was not changed.`);
  }
}

/** Its message is written for the user. */
export class SaveError extends Error {}
