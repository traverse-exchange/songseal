import { Capacitor } from "@capacitor/core";
import { Directory, Filesystem } from "@capacitor/filesystem";
import { Share } from "@capacitor/share";

import type { SaveWavResult } from "./save-wav";

/** Max bytes per `String.fromCharCode` chunk when building base64 (avoids call-stack limits). */
export const BASE64_ENCODE_CHUNK_BYTES = 0x8000;

export type MobileFilesystem = Pick<typeof Filesystem, "writeFile" | "getUri" | "deleteFile">;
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

function sanitizeFileName(name: string): string {
  const base = name.trim() || "songseal-encoded.wav";
  const withExt = base.toLowerCase().endsWith(".wav") ? base : `${base}.wav`;
  return withExt.replace(/[/\\?%*:|"<>]/g, "-");
}

export function isCapacitorNativePlatform(deps: MobileSaveDeps = defaultDeps()): boolean {
  return deps.isNativePlatform();
}

/**
 * Writes a WAV to app cache via the native filesystem bridge, then opens the system share sheet.
 */
export async function saveWavViaCapacitor(
  blob: Blob,
  suggestedName: string,
  deps: MobileSaveDeps = defaultDeps(),
): Promise<SaveWavResult> {
  const fileName = sanitizeFileName(suggestedName);
  const relativePath = `exports/${Date.now()}-${fileName}`;
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const base64 = uint8ArrayToBase64(bytes);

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
        title: "Songseal encoded WAV",
        text: "Lossless encoded audio — keep as WAV and share the password separately.",
        url: uri,
        dialogTitle: "Save or share WAV",
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (/cancel|dismiss|abort/i.test(message)) {
        return "cancelled";
      }
      throw error;
    }

    return "saved";
  } finally {
    try {
      await deps.filesystem.deleteFile({
        path: relativePath,
        directory: Directory.Cache,
      });
    } catch {
      // Best-effort cleanup of cache export.
    }
  }
}