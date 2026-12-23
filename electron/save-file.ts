import { randomBytes } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

/** Matches the longest song Songseal can seal: 158,760,000 samples, plus a WAV header. */
export const MAX_SAVED_WAV_BYTES = 158_760_000 * 2 + 44;

export interface SaveRequest {
  name: string;
  bytes: Uint8Array;
  sourcePath: string;
}

/** Checks what the page sent before any of it reaches the file system. */
export function parseSaveRequest(name: unknown, bytes: unknown, sourcePath: unknown): SaveRequest {
  if (typeof name !== "string" || typeof sourcePath !== "string" || !(bytes instanceof Uint8Array)) {
    throw new Error("The save request was not valid.");
  }
  const header = Buffer.from(bytes.buffer, bytes.byteOffset, Math.min(bytes.byteLength, 12)).toString("latin1");
  if (bytes.byteLength < 44 || !header.startsWith("RIFF") || !header.endsWith("WAVE")) {
    throw new Error("Only WAV audio can be saved.");
  }
  if (bytes.byteLength > MAX_SAVED_WAV_BYTES) throw new Error("This WAV is too large to save.");
  // Only a file name: the folder is always the user's choice in the dialog.
  const base = path.win32.basename(name).replace(/[\u0000-\u001f<>:"/\\|?*]/g, "-").replace(/^[. ]+|[. ]+$/g, "");
  const stem = base.replace(/\.wav$/i, "").slice(0, 200) || "song";
  return { name: `${stem}.wav`, bytes, sourcePath };
}

async function isSameFile(a: string, b: string): Promise<boolean> {
  const [first, second] = await Promise.all(
    [a, b].map((file) => fs.stat(file, { bigint: true }).catch(() => null)),
  );
  return Boolean(first && second && first.dev === second.dev && first.ino === second.ino);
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

/**
 * Writes the whole song beside the destination, then swaps it in. A full disk, a refused write or
 * a crash part-way leaves any file already there as it was.
 */
export async function saveSong(chosenPath: string, bytes: Uint8Array, sourcePath = ""): Promise<void> {
  let temporary = "";
  try {
    // Follow a link to the real file, so the link itself is not replaced.
    const target = await fs.realpath(chosenPath).catch(() => chosenPath);
    const existing = await fs.stat(target).catch(() => null);
    if (existing) {
      if (sourcePath && (await isSameFile(target, sourcePath))) {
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
    await renameOver(temporary, target);
  } catch (error) {
    if (temporary) await fs.rm(temporary, { force: true }).catch(() => {});
    if (error instanceof SaveError) throw error;
    throw new SaveError(`Could not save the song. ${describe(error)} Any file already there was not changed.`);
  }
}

/** Its message is written for the user. */
export class SaveError extends Error {}
