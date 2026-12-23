import { isCapacitorNativePlatform, saveWavViaCapacitor } from "./mobile-save";

export type SaveWavResult = "saved" | "cancelled";

export type SongsealDesktopSave = {
  /** `source` is the original song, which the desktop app then refuses to overwrite. */
  saveWavFile(defaultName: string, bytes: ArrayBuffer, source?: File): Promise<boolean>;
};

/**
 * Names a sealed song after its source without revealing that it holds a message.
 * A WAV source gets a number, so the suggestion never matches the original file.
 */
export function suggestSealedName(sourceName: string): string {
  const base = sourceName.replace(/\.[a-z0-9]{1,5}$/i, "").trim() || "song";
  return /\.wav$/i.test(sourceName) ? `${base} (1).wav` : `${base}.wav`;
}

/**
 * Persists a WAV blob via the Electron desktop bridge, Capacitor native share on mobile,
 * the File System Access API, or a transient download link (browser fallback).
 */
export async function saveWavBlob(
  blob: Blob,
  suggestedName: string,
  desktop?: SongsealDesktopSave | null,
  source?: File,
): Promise<SaveWavResult> {
  if (desktop?.saveWavFile) {
    const saved = await desktop.saveWavFile(suggestedName, await blob.arrayBuffer(), source);
    return saved ? "saved" : "cancelled";
  }

  if (isCapacitorNativePlatform()) {
    return saveWavViaCapacitor(blob, suggestedName);
  }

  const picker = (
    globalThis as typeof globalThis & {
      showSaveFilePicker?: (options: {
        suggestedName?: string;
        types?: { description: string; accept: Record<string, string[]> }[];
      }) => Promise<FileSystemFileHandle>;
    }
  ).showSaveFilePicker;

  if (picker) {
    try {
      const handle = await picker({
        suggestedName,
        types: [{ description: "WAV audio", accept: { "audio/wav": [".wav"] } }],
      });
      const writable = await handle.createWritable();
      await writable.write(blob);
      await writable.close();
      return "saved";
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") {
        return "cancelled";
      }
    }
  }

  if (typeof document === "undefined") {
    throw new Error("No save destination available in this environment.");
  }

  const link = document.createElement("a");
  const url = URL.createObjectURL(blob);
  link.href = url;
  link.download = suggestedName;
  link.click();
  URL.revokeObjectURL(url);
  return "saved";
}