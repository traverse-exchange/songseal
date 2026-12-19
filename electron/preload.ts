import { contextBridge, ipcRenderer } from "electron";

export type SongsealDesktopApi = {
  readonly isDesktop: true;
  saveWavFile(defaultName: string, bytes: ArrayBuffer): Promise<boolean>;
};

const songsealDesktop: SongsealDesktopApi = {
  isDesktop: true,
  saveWavFile(defaultName: string, bytes: ArrayBuffer): Promise<boolean> {
    return ipcRenderer.invoke("songseal:save-wav", defaultName, new Uint8Array(bytes));
  },
};

contextBridge.exposeInMainWorld("songsealDesktop", songsealDesktop);