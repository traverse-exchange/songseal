import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  nativeImage,
  session,
  Tray,
  type IpcMainInvokeEvent,
} from "electron";
import { existsSync } from "node:fs";
import path from "node:path";
import {
  contentSecurityPolicy,
  isAllowedNavigationUrl,
  isAllowedRequestUrl,
} from "./net-policy";
import { parseSaveRequest, protectOriginal, SaveError, saveSong } from "./save-file";

const DEV_SERVER_URL = "http://127.0.0.1:43123";
const isDev = !app.isPackaged;

// Send anything Chromium tries to fetch to a proxy that cannot exist, because nothing can listen
// on port 0. This covers what the request filter cannot see, such as WebRTC over TCP. It also
// stops the search for a real proxy, which on Windows looked up "wpad" at every start.
app.commandLine.appendSwitch("proxy-server", "socks5://127.0.0.1:0");
// Name lookups do not use the proxy, and a page can ask for one with a dns-prefetch link. The
// name itself could carry data out, so no name resolves. Development needs its local server.
app.commandLine.appendSwitch("host-resolver-rules", "MAP * ~NOTFOUND, EXCLUDE 127.0.0.1");

/** What the page may use: copying a message, and asking that saved songs are not cleared when the disk is full. */
const ALLOWED_PERMISSIONS: ReadonlySet<string> = new Set(["clipboard-sanitized-write", "persistent-storage"]);

let tray: Tray | null = null;

function appRoot(): string {
  return app.getAppPath();
}

function resolvePreloadPath(): string {
  return path.join(appRoot(), "dist-electron", "preload.js");
}

function resolveIndexHtml(): string {
  return path.join(appRoot(), "dist", "index.html");
}

function resolveWindowIconPath(): string | undefined {
  if (process.platform === "darwin") {
    return undefined;
  }
  const candidates = [
    path.join(appRoot(), "build", "icon.png"),
    path.join(appRoot(), "build", "icons", "256x256.png"),
  ];
  for (const candidate of candidates) {
    try {
      if (existsSync(candidate)) {
        return candidate;
      }
    } catch {
      /* ignore */
    }
  }
  return undefined;
}

function resolveTrayIconPath(): string {
  const resourceTray = path.join(process.resourcesPath, "tray", "tray-32.png");
  const devTray = path.join(appRoot(), "build", "tray", "tray-32.png");
  const fallback = path.join(appRoot(), "build", "icons", "32x32.png");
  for (const candidate of [resourceTray, devTray, fallback]) {
    try {
      if (existsSync(candidate)) {
        return candidate;
      }
    } catch {
      /* ignore */
    }
  }
  return devTray;
}

function installTray(): void {
  const icon = nativeImage.createFromPath(resolveTrayIconPath());
  if (icon.isEmpty()) {
    return;
  }
  if (process.platform === "darwin") {
    icon.setTemplateImage(true);
  }
  tray = new Tray(icon);
  tray.setToolTip("Songseal");
}

function enforceOfflineSession(): void {
  const ses = session.defaultSession;
  // RC-P0-001: Chromium may fetch spellcheck dictionaries before webRequest hooks
  // run on cold start; disable at the session level before any BrowserWindow exists.
  ses.setSpellCheckerEnabled(false);
  ses.setSpellCheckerLanguages([]);

  // Without these handlers Electron grants everything a page asks for, the microphone and
  // camera included.
  ses.setPermissionRequestHandler((_contents, permission, callback) => callback(ALLOWED_PERMISSIONS.has(permission)));
  ses.setPermissionCheckHandler((_contents, permission) => ALLOWED_PERMISSIONS.has(permission));

  const csp = contentSecurityPolicy(isDev);

  ses.webRequest.onHeadersReceived((details, callback) => {
    const responseHeaders = { ...details.responseHeaders };
    responseHeaders["Content-Security-Policy"] = [csp];
    callback({ responseHeaders });
  });

  ses.webRequest.onBeforeRequest({ urls: ["<all_urls>"] }, (details, callback) => {
    if (isAllowedRequestUrl(details.url, isDev, path.dirname(resolveIndexHtml()))) {
      callback({});
    } else {
      callback({ cancel: true });
    }
  });
}

/** Only the app's own page, in the main frame of one of its windows, may ask for anything. */
function windowThatAsked(event: IpcMainInvokeEvent): BrowserWindow {
  const win = BrowserWindow.fromWebContents(event.sender);
  const frame = event.senderFrame;
  if (
    !win ||
    !frame ||
    frame !== event.sender.mainFrame ||
    !isAllowedNavigationUrl(frame.url, isDev, path.dirname(resolveIndexHtml()))
  ) {
    throw new Error("Refused a request from an unknown page.");
  }
  return win;
}

let saving = false;

function registerIpc(): void {
  ipcMain.handle("songseal:protect-original", async (event, file: unknown): Promise<void> => {
    windowThatAsked(event);
    if (typeof file === "string" && file) await protectOriginal(file);
  });
  ipcMain.handle(
    "songseal:save-wav",
    async (event, ...args: unknown[]): Promise<{ saved: boolean; error?: string }> => {
      const win = windowThatAsked(event);
      const { name, bytes } = parseSaveRequest(args[0], args[1]);
      if (saving) return { saved: false, error: "Another save is still open. Finish it first." };
      saving = true;
      try {
        const { canceled, filePath } = await dialog.showSaveDialog(win, {
          title: "Save encoded WAV",
          defaultPath: name,
          filters: [{ name: "WAV audio", extensions: ["wav"] }],
        });
        if (canceled || !filePath) return { saved: false };
        await saveSong(filePath, bytes);
        return { saved: true };
      } catch (error) {
        return { saved: false, error: error instanceof SaveError ? error.message : "Could not save the song." };
      } finally {
        saving = false;
      }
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
    icon: resolveWindowIconPath(),
    webPreferences: {
      preload: resolvePreloadPath(),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      spellcheck: false,
    },
  });

  // WebRTC may only use UDP through a proxy that supports it, and ours does not exist.
  win.webContents.setWebRTCIPHandlingPolicy("disable_non_proxied_udp");

  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));

  win.webContents.on("will-navigate", (event, url) => {
    if (!isAllowedNavigationUrl(url, isDev, path.dirname(resolveIndexHtml()))) {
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

// A second copy could not open the vault's storage, so show the running window instead.
const isFirstInstance = app.requestSingleInstanceLock();
if (!isFirstInstance) app.quit();
app.on("second-instance", () => {
  const [win] = BrowserWindow.getAllWindows();
  if (win?.isMinimized()) win.restore();
  win?.show();
  win?.focus();
});

app.whenReady().then(async () => {
  if (!isFirstInstance) return;
  enforceOfflineSession();
  registerIpc();
  installTray();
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