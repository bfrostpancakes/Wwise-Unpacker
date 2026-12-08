# Wwise-Unpacker / Wwise Audio Studio — Architecture

## 1. System Overview & Entry Points
Windows-64bit toolkit for inspecting, previewing, unpacking, replacing, and repacking Audiokinetic Wwise game audio (`.pck`, `.bnk`, `.wem`).

- **Wwise Audio Studio (Desktop App):** Electron 35 + React 19 + TypeScript + Vite app in `ui/`, launched via `Launch UI.bat` (auto-installs `node_modules` and runs `npm run build` on first launch before `npx electron .`).
- **Legacy Batch Pipeline:** `Unpack to MP3.bat` and `Unpack to OGG.bat` process containers placed in `Game Files/` through `Tools/Decoding/` (`quickbms.exe` + `wavescan.bms`, `bnkextr.exe`, `ww2ogg.exe`, `revorb.exe`, `ffmpeg.exe`) into `MP3/` or `OGG/`.

## 2. Directory & Module Map

### Root & Bundled Tools
- `Launch UI.bat`, `Unpack to MP3.bat`, `Unpack to OGG.bat`, `README.md`
- `Game Files/`, `MP3/`, `OGG/`, `Tools/Decoding/` — Legacy batch I/O staging folders.
- `Tools/` — Bundled Windows binaries copied as Electron `extraResources` (`!Decoding/*`):
  - `Tools/vgmstream/vgmstream-cli.exe` (+ codec DLLs) — Universal Wwise decoder (Vorbis, WEM Opus, PTADPCM, ADPCM, PCM, AAC).
  - `Tools/ww2ogg.exe`, `Tools/packed_codebooks_aoTuV_603.bin`, `Tools/revorb.exe` — Lossless Wwise Vorbis → OGG rebuilder.
  - `Tools/ffmpeg.exe` — WAV/OGG/MP3 transcoding and 16-bit PCM normalization.
  - `Tools/quickbms.exe`, `Tools/wavescan.bms` — Non-interactive fallback scanner for non-standard containers.
  - `Tools/bnkextr.exe` — Legacy SoundBank extractor used by the `.bat` scripts.
  - `Tools/wwnames-default.txt` — Baseline `wwiser`-compatible FNV-1 wordlist for resolving common Wwise Bank/Event/Bus names.
  - `Tools/WwiseTemplate/` *(generated at runtime)* — Per-Wwise-version template `.wproj` + `Conversion Settings/Default Work Unit.wwu`.

### Shared Types (`ui/shared/`)
- `ui/shared/types.ts` — Environment-agnostic IPC DTOs (`LoadedArchive`, `AudioEntry`, `WwiseContext`, `AcousticProfile`, `ToolStatus`, `JobProgressEvent`, `OpenFilesResult`, `AnalyzeEntriesRequest`/`Result`, `UnpackRequest`/`Result`, `PackRequest`/`Result`, `StandaloneConvertRequest`/`Result`, `PreviewResult`) and `ENCODE_PROFILES` (`wwise-vorbis-high|max|med`, `wwise-opus-128|96|64`, `wwise-adpcm`, `wwise-pcm`, `builtin-pcm`).

### Electron Main & Preload (`ui/electron/`)
- `ui/electron/main.ts` — `BrowserWindow` lifecycle (`contextIsolation: true`, `nodeIntegration: false`), `%APPDATA%/.../wwise-studio-settings.json` persistence (`selectedWwisePath`, `userHashDictPaths`), privileged `wwise-audio://` scheme registration, and all `ipcMain.handle` registrations.
- `ui/electron/preload.ts` — Exposes typed `window.wwiseApi` (`WwiseStudioApi`) via `contextBridge` and wraps `webUtils.getPathForFile` for drag-and-drop paths.
- `ui/electron/audioProtocol.ts` — `wwise-audio://play?path=...` handler returning streaming `Response` objects (`200 OK`, `206 Partial Content`, `416 Range Not Satisfiable`) with byte-range parsing and safe `%` filename resolution.

### Wwise Binary & Codec Engine (`ui/electron/wwise/`)
- `archiveManager.ts` — Stateful session orchestrator (`Map<archiveId, LoadedArchiveState>`): recursive drop ingestion (max depth 4, including `.txt` wordlists), cross-archive HIRC/STID + FNV-1 context resolution, Wwise ID filename auto-matching, `.forge` warning guard, cached audio preview generation, on-demand concurrent acoustic analysis, concurrent unpack + `wwise-manifest.json`, `.pck`/`.bnk` repacking (with optional `.bak` backup), and standalone batch `.wem` conversion.
- `archiveLoader.ts` — Container loader dispatching `.wem` (standalone), `.bnk` (`parseBnkBuffer`), `.pck` (`parsePckFile`), or QuickBMS fallback; builds `InternalEntrySource` byte-range maps, retains parsed `BankHircGraph`/`STID` tables, hydrates cached `AcousticProfile`s, and parses leading decimal/`0x` hex Wwise IDs from filenames.
- `pckContainer.ts` — `AKPK` `.pck` binary parser: LE/BE detection, UTF-8/UTF-16 language map, 32-bit Bank & WEM tables (20-byte records), optional 64-bit External WEM table (24-byte records), and FD chunk-skipping embedded `.bnk` probing (`parseBnkFromFd`).
- `pckRepacker.ts` — Streaming 4 MB chunked `AKPK` repacker: auto-synchronizes `PrefetchStreaming` pairs (`pck-wem` full stream + `.bnk` `DIDX` prefix), rebuilds modified embedded `.bnk` payloads, patches `HIRC` across all embedded banks (including event-only banks referencing streamed WEMs), recomputes `blockSize`-aligned byte/block offsets across all three tables, and swaps via `.tmp_repack` when overwriting in place.
- `bnkContainer.ts` — `BKHD` SoundBank chunk parser/repacker (`parseBnkBuffer`, `parseBnkFromFd`, `repackBnkBuffer`, `patchBnkHircBuffer`): parses `STID`/`HIRC`, rebuilds `DIDX` + 16-byte-aligned `DATA` chunks, and patches `HIRC` `AkBankSourceData` headers (`ulPluginID`, `uFileOffset`, `uInMemoryMediaSize`) while keeping `BKHD`, `STID`, and other chunks byte-identical.
- `hircParser.ts`, `wwiseGraph.ts` — Two-pass bounds-checked `STID` + `HIRC` parser & copy-on-write `patchHircChunk` (`CAkSound`, `CAkMusicTrack`, `RanSeqCntr`, `SwitchCntr`, `ActorMixer`, `LayerCntr`, `Action`, `Event` across Wwise v62–v154+) and cross-bank graph index attaching `WwiseContext` (bank/event/bus names, parent container, sibling counts) to every reachable `.wem`.
- `fnvHash.ts` — Wwise 32-bit FNV-1 hasher (`offset = 0x811c9dc5`, `prime = 0x01000193`) and `HashDictionary` loader for `wwnames.txt` wordlists.
- `audioProfiler.ts` — On-demand PCM WAV acoustic profiler computing Peak dBFS, RMS dBFS, Crest Factor, 150 ms attack ratio, and `Shot / Impact` / `Short Foley` / `Sustained / Loop` tags, with persistent JSON cache under `%TEMP%/wwise-audio-studio/analysis/`.
- `wemInspector.ts` — RIFF/RIFX `.wem` header/codec/duration/`LIST adtl labl` cue parser; `isWwiseStreamBuffer` (detects Wwise streams saved as `.wav` via exclusive tags/chunks and overloaded `0xFFFE`/`0x0002`/`0x0069` layouts); `sanitizeFloatWavBuffer` (clamps `NaN`/`Inf` and scales peaks `> 1.0` in 32/64-bit IEEE float WAVs); `buildWwisePcmWem` (`0xFFFE` PCM `.wem` writer).
- `audioDecoder.ts` — Bounded concurrency worker pool (`2..8` CPUs), `decodeWemBytes`, and `normalizeAudioFileToPcmWav` (routes Wwise streams to `decodeWemBytes`, sanitizes float WAVs, normalizes via `ffmpeg`, falls back to `vgmstream-cli`).
- `wwiseCliEncoder.ts` — `encodeBatchToWem`: valid `.wem` direct passthrough, zero-install `builtin-pcm` (`ffmpeg` 48 kHz WAV → `0xFFFE` `.wem`), or `WwiseConsole.exe` / `WwiseCLI.exe` external-source batch conversion via generated `.wproj` / `.wwu` / `.wsources`.
- `toolPaths.ts` — Resolves `Tools/` in dev (`../Tools`) vs. packaged (`process.resourcesPath/Tools`); auto-discovers local Audiokinetic Wwise installs via `%WWISEROOT%`, `%WWISESDK%`, and standard `Program Files` paths (flags Opus support for `WwiseConsole` or `>= 2019.2`).
- `wavescanFallback.ts` — Non-interactive `quickbms.exe -K -Y -Q wavescan.bms` scanner producing read-only `raw` entries (`canRepack: false`).

### Renderer UI (`ui/src/`)
- `main.tsx`, `App.tsx`, `electron.d.ts`, `formatters.ts`, `styles.css` — Root React state (loaded archives, active preview + monotonic request-ID cancellation + debounce timer, global/row drag depth guards, overwrite queue, job progress, toast stack).
- Pure logic helpers:
  - `replacementFlow.ts` — Drag event type/file filters and `OverwriteBatchState` state machine (`yes` | `no` | `yes-all` | `no-all`).
  - `trackSorting.ts` — 3-step column sort (`asc` → `desc` → archive order) including Wwise `context`, `channels`, and acoustic `signal` (`crestDb`), keeping unlinked/unnamed/null rows at the bottom.
  - `trackGrouping.ts` — Client-side context/channel/duration/bank/acoustic/pivot filtering and fixed-height virtualized grouping (`Flat` | `Bank` | `Container` | `Event`).
  - `trackNavigation.ts` — `Tab` / `Shift+Tab` keyboard intercept guards, header-skipping adjacent track lookup (`getAdjacentVirtualTrack`), and virtualized row scroll calculation.
- Components (`ui/src/components/`):
  - `TopBar.tsx` — Mode tabs (`Archive Unpack & Pack`, `Audio -> .WEM Converter`) and Wwise CLI readiness pill.
  - `ArchiveSidebar.tsx`, `ArchiveActionBar.tsx`, `HeroDropzone.tsx` — Container list (with BNK/Event badges), export format selector (`.OGG`/`.WAV`/`.MP3`/`.WEM`), on-demand `"Analyze Visible"` trigger, unpack/pack triggers, and empty drop state.
  - `TrackTable.tsx`, `TrackGroupRow.tsx`, `TrackRow.tsx` — Virtualized list (`ROW_HEIGHT = 44`), expanded search/bank/channel/duration/codec/signal filters, fixed-height group headers, clickable sibling/event context pivot pills, per-row drag-and-drop, and `Tab`/`Shift+Tab` playback stepping (90 ms debounce on held key repeat).
  - `AudioPlayerBar.tsx` — `<audio>` player bound to `wwise-audio://` URLs with Original vs. Replaced A/B source toggle and live Wwise context display.
  - `OverwriteConfirmModal.tsx`, `PackModal.tsx`, `SettingsModal.tsx` (Wwise CLI + `wwnames.txt` dictionary manager), `WemConverterView.tsx`, `ToastStack.tsx`.

## 3. IPC & Custom Protocol Contracts

| Channel / Scheme | Direction | Purpose |
| --- | --- | --- |
| `wwise-audio://play?path=...` | Renderer → Main (`protocol.handle`) | Streaming local preview audio with HTTP `Range` (`200`/`206`/`416`). |
| `tools:status`, `tools:set-wwise`, `tools:browse-wwise` | Renderer → Main | Inspect bundled tools & Wwise CLI installs; persist selected executable. |
| `tools:browse-hash-dict`, `tools:remove-hash-dict` | Renderer → Main | Load/remove `wwnames.txt` wordlists and re-resolve open archive context live. |
| `dialog:pick-files`, `dialog:pick-folder`, `dialog:pick-save` | Renderer → Main | Native open/folder/save dialogs (`containers` or `audio` filters). |
| `archive:open-paths`, `archive:remove` | Renderer → Main | Ingest containers, `.txt` wordlists, and replacement IDs; unload archive. |
| `audio:preview`, `audio:analyze-entries` | Renderer → Main | Decode/normalize track preview; lazily compute & cache acoustic metrics. |
| `archive:unpack`, `archive:pack`, `audio:convert-wem` | Renderer → Main | Concurrent unpack, container repack, and standalone audio → `.wem` batch encode. |
| `fs:file-size`, `shell:open-path` | Renderer → Main | Query file byte size for picked replacements; reveal file/folder in Explorer. |
| `job:progress` | Main → Renderer (`webContents.send`) | Streams `JobProgressEvent` updates for unpack/pack/encode/analyze phases. |

## 4. Core Data Flows & Non-Obvious Constraints
- **Dual TypeScript Targets:** Renderer uses `ui/tsconfig.json` (`ESNext` + Vite bundler, `@shared` alias in `vite.config.ts`); Electron main/preload use `ui/tsconfig.electron.json` (`CommonJS` → `ui/dist-electron/`, excluding `*.test.ts`). Keep `ui/shared/types.ts` free of Node/DOM APIs and imported via relative paths from `electron/`.
- **Decode Priority (`audioDecoder.ts`):** Wwise Vorbis → `.ogg` tries lossless `ww2ogg` + `revorb` first (falling back to `vgmstream-cli` on custom codebooks). All other codecs/formats decode via `vgmstream-cli` → WAV (and `ffmpeg` for `.ogg`/`.mp3`).
- **Replacement Audio Sanitization:** Dropped/selected replacements (for both preview and WEM encoding) run through `normalizeAudioFileToPcmWav` to prevent static/clipping from Wwise streams masquerading as `.wav` or unnormalized 32/64-bit IEEE float WAVs; preview overrides downmix to `maxChannels: 2` while WEM staging resamples to `48000` Hz.
- **Preview Caching:** Cached under `%TEMP%/wwise-audio-studio/preview/` keyed by archive `size` + `mtimeMs` (or override `path|size|mtimeMs|preview_v1`), with atomic `.tmp.wav` rename for overrides.
- **Repacking Constraints:**
  - `canRepack` is `true` only for `AKPK` `.pck` and `BKHD` `.bnk` with `DIDX`/`DATA` entries (event-only `HIRC` `.bnk`, standalone `.wem`, and QuickBMS `raw` scans are read-only).
  - `.bnk` `DATA` entries after index `0` must be padded to 16-byte boundaries; built-in `0xFFFE` PCM `.wem` files emit a 12-byte `JUNK` chunk so PCM sample data starts at offset `64` (16-byte aligned); `.pck` entries align to each entry's `blockSize`.
  - Repacking patches `HIRC` `CAkSound`/`CAkMusicTrack` `AkBankSourceData` headers (`ulPluginID`, legacy `uFileOffset`, and `uInMemoryMediaSize`) across modified and event-only embedded banks, and auto-syncs `PrefetchStreaming` `.pck`/`.bnk` prefix pairs.
  - In-place `.pck` repacks stream into `<output>.tmp_repack`, close the source FD, then atomically rename.
  - `.bak` backups are only created if `<outputPath>.bak` does not already exist (never clobbers an original backup).

## 5. Build, Packaging & Test Commands
Run from `ui/`:
- `npm run dev` — Concurrent Vite dev server (`http://localhost:5173`) + Electron main watch/launch (`VITE_DEV_SERVER_URL` optional in `main.ts`).
- `npm run build` — Builds renderer (`ui/dist/`) via Vite and main/preload (`ui/dist-electron/`) via `tsc -p tsconfig.electron.json`.
- `npm start` — Runs `npm run build && electron .`.
- `npm run package` — Builds Windows x64 `portable` and `nsis` targets into `ui/release/` via `electron-builder`.
- `npm run typecheck` — Checks both `tsconfig.json` and `tsconfig.electron.json` with `--noEmit`.
- `npm test` — Runs Vitest (`vitest run`) across all 4 suites:
  - `ui/electron/wwise/wwiseEngine.test.ts` — WEM inspection, float WAV sanitization, `AKPK`/`BKHD` round-trip repacking, Wwise CLI XML builders, `ArchiveManager`, and `wwise-audio://` byte-range responses.
  - `ui/src/replacementFlow.test.ts` — Drag filtering and overwrite confirmation batch state transitions.
  - `ui/src/trackNavigation.test.ts` — `Tab`/`Shift+Tab` intercept rules, wrap-around navigation, and virtual scroll math.
  - `ui/src/trackSorting.test.ts` — 3-step sort toggling and column comparator edge cases.
