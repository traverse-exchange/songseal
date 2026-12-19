import { isCapacitorNativePlatform, saveWavViaCapacitor } from "../mobile-save";
import { saveWavBlob, type SongsealDesktopSave, type SaveWavResult } from "../save-wav";

/**
 * Native share on web (Web Share API with files), mobile (Capacitor), or desktop save dialog fallback.
 */
export async function shareOrSaveWavBlob(
  blob: Blob,
  suggestedName: string,
  desktop?: SongsealDesktopSave | null,
): Promise<SaveWavResult> {
  if (desktop?.saveWavFile) {
    return saveWavBlob(blob, suggestedName, desktop);
  }

  if (isCapacitorNativePlatform()) {
    return saveWavViaCapacitor(blob, suggestedName);
  }

  if (typeof navigator !== "undefined" && typeof File !== "undefined" && navigator.share) {
    const file = new File([blob], suggestedName, { type: "audio/wav" });
    const canShare =
      typeof navigator.canShare === "function" ? navigator.canShare({ files: [file] }) : true;
    if (canShare) {
      try {
        await navigator.share({
          files: [file],
          title: "Songseal sealed WAV",
          text: "Lossless sealed audio — share the password separately and offline.",
        });
        return "saved";
      } catch (error) {
        if (error instanceof DOMException && error.name === "AbortError") {
          return "cancelled";
        }
      }
    }
  }

  return saveWavBlob(blob, suggestedName, desktop);
}