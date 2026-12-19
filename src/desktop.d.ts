import type { SongsealDesktopSave } from "./lib/save-wav";

export type SongsealDesktopApi = SongsealDesktopSave & {
  readonly isDesktop: true;
};

declare global {
  interface Window {
    songsealDesktop?: SongsealDesktopApi;
  }
}

export {};