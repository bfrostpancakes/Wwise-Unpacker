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

declare global {
  interface Window {
    wwiseApi: WwiseStudioApi;
  }
}
