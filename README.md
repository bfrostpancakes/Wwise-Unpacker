# Wwise-Unpacker & Wwise Audio Studio

A **Windows 64-bit** toolkit for inspecting, previewing, analyzing, unpacking, replacing, and repacking **Audiokinetic Wwise** game audio (`.pck`, `.bnk`, and `.wem`).

Works with any game that uses Wwise audio (such as *Assassin's Creed*, *Life is Strange*, and other PC titles). Includes both **Wwise Audio Studio** (a full drag-and-drop Electron desktop app) and the **classic batch scripts** for quick zero-Node extraction.

---

## What the Tool Can Do

- **Multi-Container & Multi-Codec Support**:
  - Reads **`AKPK` `.pck`** packages (32-bit Bank & WEM tables, 64-bit external WEM tables, embedded `.bnk` SoundBanks, little- and big-endian), **`BKHD` `.bnk`** SoundBanks, and standalone **`.wem`** files, with an automatic **QuickBMS `wavescan.bms`** fallback for non-standard raw archives.
  - Decodes **Wwise Vorbis**, **WEM Opus**, **ADPCM**, **PTADPCM**, **PCM**, and **AAC** using bundled `vgmstream-cli`, lossless `ww2ogg` + `revorb`, and `ffmpeg`.
- **Instant Audio Preview & Keyboard Stepping**:
  - Built-in streaming audio player with seek, volume, and an **Original vs. Replaced (A/B)** toggle.
  - Press **`Tab`** / **`Shift+Tab`** to rapidly audition tracks in sequence (skips group headers automatically).
- **Wwise Hierarchy (`HIRC`/`STID`) & `wwnames.txt` Resolution**:
  - Parses `STID` and `HIRC` chunks across Wwise v62–v154+ (and across multiple open containers) to map tracks to their **SoundBank**, **Event**, **Audio Bus**, and parent container (**Random/Sequence**, **Switch**, **Actor-Mixer**, **Layer**, **Music**).
  - Ships with a default FNV-1 wordlist (`Tools/wwnames-default.txt`) and supports loading community `wwiser`-compatible **`wwnames.txt`** files via **Settings** or drag-and-drop to resolve hashed Bank/Event/Bus names live.
- **Virtualized Search, Grouping, Filtering & Acoustic Profiling**:
  - Search by Wwise ID, hex ID, Event, Bank, Container, Cue, or replacement filename.
  - Group tracks by **Flat**, **Bank**, **Container**, or **Event**, click context pills to pivot to sibling/event groups, and filter by **SoundBank**, **Channels** (`Mono` / `Stereo` / `3+ch`), **Duration presets** (`<0.5s Foley`, `0.5–2.5s Shots`, `2.5–8s`, `>8s Loops`), **Codec**, **Folder/Language**, **Signal tag**, or **Modified** status.
  - Run **Analyze Visible** on demand to compute **Peak dBFS**, **RMS dBFS**, **Crest Factor**, and attack ratio (cached on disk) and auto-tag **`Shot / Impact`**, **`Short Foley`**, and **`Sustained / Loop`** sounds.
- **Concurrent Unpacking with Metadata Manifest**:
  - Export all or selected tracks in parallel to **`.OGG`**, **`.WAV`**, **`.MP3`**, or raw **`.WEM`** (organized into archive and language subfolders) along with a **`wwise-manifest.json`** index.
- **Drag-and-Drop Track Replacement & Aligned Repacking**:
  - Replace individual tracks by dropping any `.wav`, `.ogg`, `.mp3`, `.flac`, `.m4a`, `.aac`, `.opus`, or `.wem` file onto a row—or drop a folder of files named by Wwise ID (`<ID>.wav` or `0x<HexID>.ogg`) for automatic batch matching with overwrite confirmation (**Yes / No / Yes to All / No to All**).
  - Automatically sanitizes incoming replacement audio (handles Wwise streams saved as `.wav` and unnormalized 32/64-bit IEEE float WAVs to prevent static or clipping).
  - Rebuilds aligned **`AKPK` `.pck`** (including modified embedded `.bnk` banks) and **`BKHD` `.bnk`** containers in place or to a new file, with optional **`.bak`** backup protection.
- **Standalone `Audio -> .WEM Converter` & Wwise CLI Integration**:
  - Batch-convert `.wav`, `.ogg`, `.mp3`, or `.flac` files directly into game-ready `.wem` binaries.
  - Works out of the box with **Direct `.WEM` Passthrough** and **Built-in Wwise PCM** (zero external install), or auto-detects local Audiokinetic **`WwiseConsole.exe` / `WwiseCLI.exe`** installs for **Wwise Vorbis (Q4 / Q6 / Q8)**, **Wwise Opus (64 / 96 / 128 kbps)**, **Wwise ADPCM**, and **Wwise PCM**.

---

## Quick Start — Wwise Audio Studio (Desktop App)

### Prerequisites

- **Windows 64-bit**
- **Node.js** (required to run `Launch UI.bat` from source; all audio decoding binaries are already bundled in `Tools/`)
- *(Optional)* **Audiokinetic Wwise Authoring** (`WwiseConsole.exe` 2021+ or `WwiseCLI.exe` 2016–2019 via the free Audiokinetic Launcher) if you want to encode compressed **Wwise Vorbis**, **WEM Opus** (2019.2+), or **ADPCM** `.wem` files when packing or converting.

### Launching

Double-click **`Launch UI.bat`** in the project root.

On first launch, it automatically installs `ui/node_modules`, builds the Electron UI, and opens **Wwise Audio Studio**.

---

## Using Wwise Audio Studio

### 1. Inspect, Filter & Preview Audio

1. Drag and drop `.pck`, `.bnk`, or `.wem` files (or folders containing them) anywhere into the **Archive Unpack & Pack** window, or click **Browse .PCK / .BNK / .WEM Files**.
   - *Note:* Outer game archives such as Ubisoft `.forge` files must be extracted first (or load `.pck`/`.bnk` files directly from folders like `SoundData\PC\*.pck`).
2. Click any track's **Play** button to stream a cached preview, then use **`Tab`** / **`Shift+Tab`** to step forward or backward through the visible list.
3. Narrow down large soundbanks using:
   - **Search**, **SoundBank**, **Channels**, **Duration**, **Codec**, **Folder**, and **Group** (`Flat` / `Bank` / `Container` / `Event`) controls.
   - **Analyze Visible** in the action bar to calculate Crest Factor and auto-tag impacts, foley, and loops (click the **Crest** column header to sort).
   - **Wwise Name Dictionaries**: drop a community `wwnames.txt` file onto the window (or add it under **Settings -> Wwise Name Dictionary**) to resolve hashed Bank, Event, and Bus names immediately without reloading archives.

### 2. Unpack Audio

1. Choose an **Unpack Format** in the action bar: **`.OGG`**, **`.WAV`**, **`.MP3`**, or **`.WEM`**.
   - For Wwise Vorbis tracks exported to **`.OGG`**, the tool uses lossless `ww2ogg` + `revorb` first (falling back to `vgmstream-cli` if custom codebooks are encountered).
2. Click **Unpack All** (or check specific rows / group headers and click **Unpack Selected**), then pick a destination folder.
3. Exported files are saved inside an archive subfolder (and per-language subfolders when present) named `<WwiseID>[~CueName].<ext>`, alongside a **`wwise-manifest.json`** file recording IDs, codecs, and resolved Wwise context.

### 3. Replace Tracks & Repack `.PCK` / `.BNK` Containers

1. Queue replacements in either of two ways:
   - **Single track**: Drag an audio file directly onto a track row, or click the row's replace button to browse.
   - **Batch auto-match**: Drop multiple audio files (or a folder) whose filenames begin with a loaded Wwise ID (e.g., `123456789.wav` or `0x075BCD15_sfx.ogg`) onto the window. Confirm replacements in the overwrite prompt.
2. Click **Original / Replaced** in the bottom player bar to A/B compare before packing.
3. Click **Pack PCK / Pack BNK**, then:
   - Choose the output path (defaults to overwriting the source file).
   - Keep **Create `.bak` backup** checked to preserve the original file (existing `.bak` files are never overwritten).
   - Select a **Target Wwise `.WEM` Codec** profile (pre-encoded `.wem` replacements use **Direct `.WEM` Passthrough** automatically).
4. Click **Pack & Write Container**.

> **Repacking note:** Repacking is supported for `AKPK` `.pck` packages (including embedded `.bnk` audio) and `BKHD` `.bnk` SoundBanks containing `DIDX`/`DATA` audio entries. Event-only `HIRC` `.bnk` files, standalone `.wem` files, and QuickBMS fallback scans open as read-only.

### 4. Standalone `Audio -> .WEM Converter`

Switch to the **`Audio -> .WEM Converter`** tab in the top bar to batch-encode `.wav`, `.ogg`, `.mp3`, or `.flac` files into standalone `.wem` files:

| Profile | Codec | Requirement |
| --- | --- | --- |
| **Built-in Wwise PCM** | Uncompressed Wwise PCM (`0xFFFE`) | None (bundled `ffmpeg`) |
| **Wwise Vorbis — Medium / High / Max (Q4 / Q6 / Q8)** | Wwise Vorbis | Audiokinetic Wwise CLI |
| **Wwise Opus — Voice / Standard / High (64 / 96 / 128 kbps)** | WEM Opus | Audiokinetic Wwise CLI (2019.2+ / `WwiseConsole`) |
| **Wwise ADPCM** | Wwise ADPCM | Audiokinetic Wwise CLI |
| **Wwise PCM (via Wwise CLI)** | Uncompressed Wwise PCM | Audiokinetic Wwise CLI |

Click the status pill in the top-right corner to open **Settings**, inspect bundled tool status, select an auto-detected `WwiseConsole.exe` / `WwiseCLI.exe` (checked via `%WWISEROOT%`, `%WWISESDK%`, and standard `Program Files` paths), or browse to one manually.

---

## Classic Batch Unpacker (No Node.js Required)

If you only need simple Vorbis extraction from older Wwise titles (such as *Life is Strange*) without launching the desktop UI, the original batch workflow is still included:

1. Copy `.PCK` and/or `.BNK` containers into **`Game Files/`**.
2. Run **`Unpack to OGG.bat`** (recommended for best quality) or **`Unpack to MP3.bat`** (decodes to OGG first, then converts via `ffmpeg` + LAME).
3. Wait for the unpacking process to finish and collect your files from **`OGG/`** or **`MP3/`**.
   - If QuickBMS prompts about a filename conflict, type **`r`** and press Enter to rename duplicates and keep all files.
   - At the end, you will be asked whether to delete the source `.PCK`/`.BNK` files from `Game Files/`.
   - Need a player for `.OGG` files? Players like **foobar2000** or **VLC** support them natively.

*Note:* The batch scripts use `ww2ogg` + `revorb` (Vorbis only). For games using **WEM Opus**, **ADPCM**, **PTADPCM**, or **PCM**, or for repacking, use **Wwise Audio Studio** (`Launch UI.bat`).

---

## Repository Structure

```text
Wwise-Unpacker/
├── Launch UI.bat          # Launches Wwise Audio Studio (installs & builds ui/ on first run)
├── Unpack to OGG.bat      # Classic batch unpacker -> OGG/
├── Unpack to MP3.bat      # Classic batch unpacker -> MP3/
├── Game Files/            # Input staging folder for classic batch scripts
├── OGG/                   # Output folder for Unpack to OGG.bat
├── MP3/                   # Output folder for Unpack to MP3.bat
├── Tools/                 # Bundled binaries (vgmstream, ww2ogg, revorb, ffmpeg, quickbms, bnkextr, wwnames-default.txt)
├── ui/                    # Wwise Audio Studio (Electron 35 + React 19 + TypeScript + Vite)
└── docs/
    └── ARCHITECTURE.md    # Technical architecture, binary formats, IPC contracts & constraints
```

---

## Development & Packaging

Run commands from the `ui/` directory:

```powershell
cd ui
npm install
npm run dev        # Start Vite dev server + Electron app
npm run typecheck  # Type-check renderer and Electron targets
npm test           # Run Vitest unit test suites
npm run build      # Build renderer (ui/dist/) and Electron main/preload (ui/dist-electron/)
npm run package    # Build Windows x64 portable executable & NSIS installer in ui/release/
```

For subsystem internals, binary layout rules, and IPC contracts, see [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md).


