import { app, BrowserWindow, dialog, ipcMain, session } from "electron";
import fs from "node:fs/promises";
import path from "node:path";
import {
  contentSecurityPolicy,
  isAllowedNavigationUrl,
  isAllowedRequestUrl,
} from "./net-policy";

const DEV_SERVER_URL = "http://127.0.0.1:43123";
const isDev = !app.isPackaged;

function appRoot(): string {
  return app.getAppPath();
}

function resolvePreloadPath(): string {
  return path.join(appRoot(), "dist-electron", "preload.js");
}

function resolveIndexHtml(): string {
  return path.join(appRoot(), "dist", "index.html");
}

function enforceOfflineSession(): void {
  const ses = session.defaultSession;
  const csp = contentSecurityPolicy(isDev);

  ses.webRequest.onHeadersReceived((details, callback) => {
    const responseHeaders = { ...details.responseHeaders };
    responseHeaders["Content-Security-Policy"] = [csp];
    callback({ responseHeaders });
  });

  ses.webRequest.onBeforeRequest({ urls: ["<all_urls>"] }, (details, callback) => {
    if (isAllowedRequestUrl(details.url, isDev)) {
      callback({});
    } else {
      callback({ cancel: true });
    }
  });
}

function registerIpc(): void {
  ipcMain.handle(
    "songseal:save-wav",
    async (_event, defaultName: string, bytes: Uint8Array): Promise<boolean> => {
      const parent = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
      const { canceled, filePath } = await dialog.showSaveDialog(parent ?? undefined, {
        title: "Save encoded WAV",
        defaultPath: defaultName,
        filters: [{ name: "WAV audio", extensions: ["wav"] }],
      });
      if (canceled || !filePath) {
        return false;
      }
      await fs.writeFile(filePath, Buffer.from(bytes));
      return true;
    },
  );
}

async function createMainWindow(): Promise<BrowserWindow> {
  const win = new BrowserWindow({
    width: 1200,
    height: 860,
    minWidth: 900,
    minHeight: 640,
    show: false,
    autoHideMenuBar: true,
    title: "Songseal",
    webPreferences: {
      preload: resolvePreloadPath(),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
    },
  });

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (isAllowedNavigationUrl(url, isDev)) {
      return { action: "allow" };
    }
    return { action: "deny" };
  });

  win.webContents.on("will-navigate", (event, url) => {
    if (!isAllowedNavigationUrl(url, isDev)) {
      event.preventDefault();
    }
  });

  win.once("ready-to-show", () => {
    win.show();
  });

  if (isDev) {
    await win.loadURL(DEV_SERVER_URL);
    win.webContents.openDevTools({ mode: "detach" });
  } else {
    await win.loadFile(resolveIndexHtml());
  }

  return win;
}

app.whenReady().then(async () => {
  enforceOfflineSession();
  registerIpc();
  await createMainWindow();

  app.on("activate", async () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      await createMainWindow();
    }
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    app.quit();
  }
});