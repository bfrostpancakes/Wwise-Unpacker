import fs from 'node:fs';
import path from 'node:path';
import { app, BrowserWindow, dialog, ipcMain, protocol, shell } from 'electron';
import { ArchiveManager } from './wwise/archiveManager';
import { getToolStatus } from './wwise/toolPaths';
import {
  JobProgressEvent,
  PackRequest,
  StandaloneConvertRequest,
  UnpackRequest,
} from '../shared/types';

let mainWindow: BrowserWindow | null = null;
let selectedWwisePath: string | null = null;
const manager = new ArchiveManager();

function getSettingsPath(): string {
  return path.join(app.getPath('userData'), 'wwise-studio-settings.json');
}

function loadSettings(): void {
  try {
    const p = getSettingsPath();
    if (fs.existsSync(p)) {
      const parsed = JSON.parse(fs.readFileSync(p, 'utf8'));
      if (typeof parsed.selectedWwisePath === 'string') {
        selectedWwisePath = parsed.selectedWwisePath;
      }
    }
  } catch {
    // ignore corrupt settings
  }
}

function saveSettings(): void {
  try {
    fs.writeFileSync(
      getSettingsPath(),
      JSON.stringify({ selectedWwisePath }, null, 2),
      'utf8'
    );
  } catch {
    // ignore
  }
}

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1340,
    height: 860,
    minWidth: 980,
    minHeight: 640,
    backgroundColor: '#0d1117',
    title: 'Wwise Audio Studio — Unpack & Pack',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  mainWindow.setMenuBarVisibility(false);

  const devUrl = process.env.VITE_DEV_SERVER_URL;
  if (devUrl) {
    mainWindow.loadURL(devUrl);
  } else {
    mainWindow.loadFile(path.join(__dirname, '..', '..', 'dist', 'index.html'));
  }

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

protocol.registerSchemesAsPrivileged([
  {
    scheme: 'wwise-audio',
    privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true },
  },
]);

app.whenReady().then(() => {
  loadSettings();

  protocol.handle('wwise-audio', async (request) => {
    const url = new URL(request.url);
    const filePath = decodeURIComponent(url.searchParams.get('path') ?? '');
    if (!filePath || !fs.existsSync(filePath)) {
      return new Response('Audio file not found', { status: 404 });
    }
    const data = fs.readFileSync(filePath);
    const ext = path.extname(filePath).toLowerCase();
    const mime =
      ext === '.wav'
        ? 'audio/wav'
        : ext === '.ogg'
          ? 'audio/ogg'
          : ext === '.mp3'
            ? 'audio/mpeg'
            : ext === '.flac'
              ? 'audio/flac'
              : 'application/octet-stream';
    return new Response(data, {
      status: 200,
      headers: {
        'Content-Type': mime,
        'Content-Length': String(data.length),
        'Accept-Ranges': 'bytes',
      },
    });
  });

  const emitProgress = (evt: JobProgressEvent) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('job:progress', evt);
    }
  };

  ipcMain.handle('tools:status', () => getToolStatus(selectedWwisePath));

  ipcMain.handle('tools:set-wwise', (_evt, exePath: string | null) => {
    selectedWwisePath = exePath;
    saveSettings();
    return getToolStatus(selectedWwisePath);
  });

  ipcMain.handle('tools:browse-wwise', async () => {
    if (!mainWindow) return null;
    const res = await dialog.showOpenDialog(mainWindow, {
      title: 'Select WwiseConsole.exe or WwiseCLI.exe',
      filters: [{ name: 'Wwise CLI Executable', extensions: ['exe'] }],
      properties: ['openFile'],
    });
    if (res.canceled || res.filePaths.length === 0) return null;
    selectedWwisePath = res.filePaths[0];
    saveSettings();
    return getToolStatus(selectedWwisePath);
  });

  ipcMain.handle('dialog:pick-files', async (_evt, mode: 'containers' | 'audio') => {
    if (!mainWindow) return [];
    const filters =
      mode === 'containers'
        ? [
            { name: 'Wwise Audio Containers', extensions: ['pck', 'bnk', 'wem'] },
            { name: 'All Files', extensions: ['*'] },
          ]
        : [
            { name: 'Audio Files', extensions: ['wav', 'ogg', 'mp3', 'flac', 'wem', 'opus', 'm4a'] },
            { name: 'All Files', extensions: ['*'] },
          ];
    const res = await dialog.showOpenDialog(mainWindow, {
      title: mode === 'containers' ? 'Open Wwise .PCK / .BNK / .WEM Files' : 'Select Audio Files',
      filters,
      properties: ['openFile', 'multiSelections'],
    });
    return res.canceled ? [] : res.filePaths;
  });

  ipcMain.handle('dialog:pick-folder', async (_evt, title?: string) => {
    if (!mainWindow) return null;
    const res = await dialog.showOpenDialog(mainWindow, {
      title: title ?? 'Choose Output Folder',
      properties: ['openDirectory', 'createDirectory'],
    });
    return res.canceled ? null : res.filePaths[0];
  });

  ipcMain.handle('dialog:pick-save', async (_evt, defaultName: string, ext: string) => {
    if (!mainWindow) return null;
    const cleanExt = ext.replace(/^\./, '');
    const res = await dialog.showSaveDialog(mainWindow, {
      title: 'Save Repacked Wwise Container',
      defaultPath: defaultName,
      filters: [{ name: `Wwise Container (*.${cleanExt})`, extensions: [cleanExt] }],
    });
    return res.canceled ? null : res.filePath;
  });

  ipcMain.handle('archive:open-paths', (_evt, paths: string[]) => manager.openPaths(paths));
  ipcMain.handle('archive:remove', (_evt, archiveId: string) => manager.removeArchive(archiveId));
  ipcMain.handle(
    'audio:preview',
    (_evt, archiveId: string, entryUid: string, overridePath: string | null) =>
      manager.previewEntry(archiveId, entryUid, overridePath)
  );
  ipcMain.handle('archive:unpack', (_evt, req: UnpackRequest) =>
    manager.unpackEntries(req, emitProgress)
  );
  ipcMain.handle('archive:pack', (_evt, req: PackRequest) =>
    manager.packArchive(req, emitProgress)
  );
  ipcMain.handle('audio:convert-wem', (_evt, req: StandaloneConvertRequest) =>
    manager.convertStandaloneToWem(req, emitProgress)
  );
  ipcMain.handle('fs:file-size', (_evt, targetPath: string) => {
    try {
      return fs.existsSync(targetPath) ? fs.statSync(targetPath).size : 0;
    } catch {
      return 0;
    }
  });
  ipcMain.handle('shell:open-path', async (_evt, targetPath: string) => {
    if (!fs.existsSync(targetPath)) return;
    const stat = fs.statSync(targetPath);
    if (stat.isDirectory()) await shell.openPath(targetPath);
    else shell.showItemInFolder(targetPath);
  });

  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
