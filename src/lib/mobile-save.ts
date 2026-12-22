import { Capacitor } from "@capacitor/core";
import { Directory, Filesystem } from "@capacitor/filesystem";
import { Share } from "@capacitor/share";

import type { SaveWavResult } from "./save-wav";

/** Max bytes per `String.fromCharCode` chunk when building base64 (avoids call-stack limits). */
export const BASE64_ENCODE_CHUNK_BYTES = 0x8000;

export type MobileFilesystem = Pick<typeof Filesystem, "writeFile" | "getUri" | "readdir" | "rmdir">;
export type MobileShare = Pick<typeof Share, "share">;
export type MobilePlatform = Pick<typeof Capacitor, "isNativePlatform">;

export type MobileSaveDeps = {
  isNativePlatform: MobilePlatform["isNativePlatform"];
  filesystem: MobileFilesystem;
  share: MobileShare;
};

const defaultDeps = (): MobileSaveDeps => ({
  isNativePlatform: () => Capacitor.isNativePlatform(),
  filesystem: Filesystem,
  share: Share,
});

/**
 * Encodes binary data as base64 without applying `String.fromCharCode` to the whole buffer at once.
 */
export function uint8ArrayToBase64(data: Uint8Array, chunkBytes = BASE64_ENCODE_CHUNK_BYTES): string {
  if (data.length === 0) {
    return "";
  }
  const chunks: string[] = [];
  for (let offset = 0; offset < data.length; offset += chunkBytes) {
    const slice = data.subarray(offset, Math.min(offset + chunkBytes, data.length));
    let binary = "";
    for (let i = 0; i < slice.length; i++) {
      binary += String.fromCharCode(slice[i]!);
    }
    chunks.push(binary);
  }
  return btoa(chunks.join(""));
}

function sanitizeFileName(name: string, extension: string, fallback: string): string {
  const base = name.trim() || fallback;
  const withExt = base.toLowerCase().endsWith(extension) ? base : `${base}${extension}`;
  return withExt.replace(/[/\\?%*:|"<>]/g, "-");
}

export function isCapacitorNativePlatform(deps: MobileSaveDeps = defaultDeps()): boolean {
  return deps.isNativePlatform();
}

const EXPORTS = "exports";
/** Android reports a share as done when an app is chosen, which can be before that app reads the file. */
const EXPORT_KEEP_MS = 60 * 60 * 1000;

async function removeExport(folder: string, deps: MobileSaveDeps): Promise<void> {
  await deps.filesystem
    .rmdir({ path: `${EXPORTS}/${folder}`, directory: Directory.Cache, recursive: true })
    .catch(() => {});
}

/** Deletes shared copies once the receiving app has had an hour to read them. */
export async function removeOldExports(deps: MobileSaveDeps = defaultDeps()): Promise<void> {
  if (!deps.isNativePlatform()) return;
  const listing = await deps.filesystem.readdir({ path: EXPORTS, directory: Directory.Cache }).catch(() => null);
  for (const { name } of listing?.files ?? []) {
    if (!(Number(name) > Date.now() - EXPORT_KEEP_MS)) await removeExport(name, deps);
  }
}

type ShareText = { title: string; text?: string; dialogTitle: string };

/**
 * Writes a file to app cache via the native filesystem bridge, then opens the system share sheet.
 */
async function shareFileViaCapacitor(
  blob: Blob,
  fileName: string,
  shareText: ShareText,
  deps: MobileSaveDeps,
): Promise<SaveWavResult> {
  await removeOldExports(deps);
  // The receiving app sees the file name, so the time goes in the folder name instead.
  const folder = String(Date.now());
  const relativePath = `${EXPORTS}/${folder}/${fileName}`;
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const base64 = uint8ArrayToBase64(bytes);

  let mayBeRead = false;
  try {
    await deps.filesystem.writeFile({
      path: relativePath,
      data: base64,
      directory: Directory.Cache,
      recursive: true,
    });

    const { uri } = await deps.filesystem.getUri({
      path: relativePath,
      directory: Directory.Cache,
    });

    try {
      await deps.share.share({
        ...shareText,
        url: uri,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (/cancel|dismiss|abort/i.test(message)) {
        // Android can also say this when a target opens over the app, so keep the file for it.
        mayBeRead = true;
        return "cancelled";
      }
      throw error;
    }

    mayBeRead = true;
    return "saved";
  } finally {
    if (!mayBeRead) await removeExport(folder, deps);
  }
}

export function saveWavViaCapacitor(
  blob: Blob,
  suggestedName: string,
  deps: MobileSaveDeps = defaultDeps(),
): Promise<SaveWavResult> {
  return shareFileViaCapacitor(
    blob,
    sanitizeFileName(suggestedName, ".wav", "song.wav"),
    // The receiving app can read the title, so it must not say the song holds a message.
    { title: "Audio file", dialogTitle: "Save or share WAV" },
    deps,
  );
}

/** Phone web views ignore download links, so a backup has to leave through the share sheet. */
export function saveVaultBackupViaCapacitor(
  blob: Blob,
  suggestedName: string,
  deps: MobileSaveDeps = defaultDeps(),
): Promise<SaveWavResult> {
  return shareFileViaCapacitor(
    blob,
    sanitizeFileName(suggestedName, ".json", "songseal-vault-backup.json"),
    {
      title: "Songseal vault backup",
      text: "Encrypted vault backup. Your master passphrase is needed to open it.",
      dialogTitle: "Save vault backup",
    },
    deps,
  );
}
