import { contextBridge, ipcRenderer, webUtils } from 'electron';
import {
  AnalyzeEntriesRequest,
  AnalyzeEntriesResult,
  JobProgressEvent,
  LoadedArchive,
  OpenFilesResult,
  PackRequest,
  PackResult,
  PreviewResult,
  StandaloneConvertRequest,
  StandaloneConvertResult,
  ToolStatus,
  UnpackRequest,
  UnpackResult,
} from '../shared/types';

export interface WwiseStudioApi {
  getPathForFile: (file: File) => string;
  getToolStatus: () => Promise<ToolStatus>;
  setWwiseExecutable: (exePath: string | null) => Promise<ToolStatus>;
  browseWwiseExecutable: () => Promise<ToolStatus | null>;
  browseHashDictionary: () => Promise<{ status: ToolStatus; archives: LoadedArchive[] } | null>;
  removeHashDictionary: (dictPath: string) => Promise<{ status: ToolStatus; archives: LoadedArchive[] }>;
  pickFiles: (mode: 'containers' | 'audio') => Promise<string[]>;
  pickFolder: (title?: string) => Promise<string | null>;
  pickSavePath: (defaultName: string, ext: string) => Promise<string | null>;
  openPaths: (paths: string[]) => Promise<OpenFilesResult>;
  removeArchive: (archiveId: string) => Promise<void>;
  previewEntry: (
    archiveId: string,
    entryUid: string,
    overridePath?: string | null
  ) => Promise<PreviewResult>;
  analyzeEntries: (req: AnalyzeEntriesRequest) => Promise<AnalyzeEntriesResult>;
  unpackEntries: (req: UnpackRequest) => Promise<UnpackResult>;
  packArchive: (req: PackRequest) => Promise<PackResult>;
  convertStandaloneToWem: (req: StandaloneConvertRequest) => Promise<StandaloneConvertResult>;
  getFileSize: (targetPath: string) => Promise<number>;
  openInExplorer: (targetPath: string) => Promise<void>;
  onProgress: (cb: (event: JobProgressEvent) => void) => () => void;
}

const api: WwiseStudioApi = {
  getPathForFile: (file: File) => webUtils.getPathForFile(file),
  getToolStatus: () => ipcRenderer.invoke('tools:status'),
  setWwiseExecutable: (exePath) => ipcRenderer.invoke('tools:set-wwise', exePath),
  browseWwiseExecutable: () => ipcRenderer.invoke('tools:browse-wwise'),
  browseHashDictionary: () => ipcRenderer.invoke('tools:browse-hash-dict'),
  removeHashDictionary: (dictPath) => ipcRenderer.invoke('tools:remove-hash-dict', dictPath),
  pickFiles: (mode) => ipcRenderer.invoke('dialog:pick-files', mode),
  pickFolder: (title) => ipcRenderer.invoke('dialog:pick-folder', title),
  pickSavePath: (defaultName, ext) => ipcRenderer.invoke('dialog:pick-save', defaultName, ext),
  openPaths: (paths) => ipcRenderer.invoke('archive:open-paths', paths),
  removeArchive: (archiveId) => ipcRenderer.invoke('archive:remove', archiveId),
  previewEntry: (archiveId, entryUid, overridePath) =>
    ipcRenderer.invoke('audio:preview', archiveId, entryUid, overridePath ?? null),
  analyzeEntries: (req) => ipcRenderer.invoke('audio:analyze-entries', req),
  unpackEntries: (req) => ipcRenderer.invoke('archive:unpack', req),
  packArchive: (req) => ipcRenderer.invoke('archive:pack', req),
  convertStandaloneToWem: (req) => ipcRenderer.invoke('audio:convert-wem', req),
  getFileSize: (targetPath) => ipcRenderer.invoke('fs:file-size', targetPath),
  openInExplorer: (targetPath) => ipcRenderer.invoke('shell:open-path', targetPath),
  onProgress: (cb) => {
    const listener = (_evt: Electron.IpcRendererEvent, data: JobProgressEvent) => cb(data);
    ipcRenderer.on('job:progress', listener);
    return () => ipcRenderer.removeListener('job:progress', listener);
  },
};

contextBridge.exposeInMainWorld('wwiseApi', api);
