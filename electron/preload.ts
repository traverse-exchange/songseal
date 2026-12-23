import { contextBridge, ipcRenderer, webUtils } from "electron";

export type SongsealDesktopApi = {
  readonly isDesktop: true;
  saveWavFile(defaultName: string, bytes: ArrayBuffer, source?: File): Promise<boolean>;
};

const songsealDesktop: SongsealDesktopApi = {
  isDesktop: true,
  async saveWavFile(defaultName: string, bytes: ArrayBuffer, source?: File): Promise<boolean> {
    // Lets the main process refuse to overwrite the original song. The page never sees the path.
    const sourcePath = source ? webUtils.getPathForFile(source) : "";
    const { saved, error } = await ipcRenderer.invoke(
      "songseal:save-wav",
      defaultName,
      new Uint8Array(bytes),
      sourcePath,
    );
    if (error) throw new Error(error);
    return saved;
  },
};

contextBridge.exposeInMainWorld("songsealDesktop", songsealDesktop);