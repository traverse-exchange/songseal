import { contextBridge, ipcRenderer, webUtils } from "electron";

export type SongsealDesktopApi = {
  readonly isDesktop: true;
  saveWavFile(defaultName: string, bytes: ArrayBuffer): Promise<boolean>;
  protectOriginal(song: File): Promise<void>;
};

const songsealDesktop: SongsealDesktopApi = {
  isDesktop: true,
  async saveWavFile(defaultName: string, bytes: ArrayBuffer): Promise<boolean> {
    const { saved, error } = await ipcRenderer.invoke(
      "songseal:save-wav",
      defaultName,
      new Uint8Array(bytes),
    );
    if (error) throw new Error(error);
    return saved;
  },
  protectOriginal(song: File): Promise<void> {
    // The page never sees where the file is.
    return ipcRenderer.invoke("songseal:protect-original", webUtils.getPathForFile(song));
  },
};

contextBridge.exposeInMainWorld("songsealDesktop", songsealDesktop);