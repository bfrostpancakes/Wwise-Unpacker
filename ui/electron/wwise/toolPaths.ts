import fs from 'node:fs';
import path from 'node:path';
import { ToolStatus, WwiseCliInstall } from '../../shared/types';

export interface ResolvedTools {
  toolsDir: string;
  vgmstreamCli: string;
  ww2ogg: string;
  ww2oggCodebooks: string;
  revorb: string;
  ffmpeg: string;
  quickbms: string;
  wavescanBms: string;
  defaultWwnames: string;
}

/**
 * Resolves the bundled Tools directory in both dev mode (../Tools)
 * and packaged Electron builds (process.resourcesPath/Tools).
 */
export function resolveToolsDir(): string {
  const candidates: string[] = [];

  if (typeof process.resourcesPath === 'string') {
    candidates.push(path.join(process.resourcesPath, 'Tools'));
  }
  // Dev / dist-electron/electron/wwise -> ../../../.. -> repo root/Tools
  candidates.push(path.resolve(__dirname, '..', '..', '..', '..', 'Tools'));
  candidates.push(path.resolve(__dirname, '..', '..', '..', 'Tools'));
  candidates.push(path.resolve(process.cwd(), '..', 'Tools'));
  candidates.push(path.resolve(process.cwd(), 'Tools'));

  for (const dir of candidates) {
    if (fs.existsSync(dir) && fs.existsSync(path.join(dir, 'ffmpeg.exe'))) {
      return dir;
    }
  }
  return candidates[0];
}

export function getResolvedTools(customToolsDir?: string): ResolvedTools {
  const toolsDir = customToolsDir ?? resolveToolsDir();
  return {
    toolsDir,
    vgmstreamCli: path.join(toolsDir, 'vgmstream', 'vgmstream-cli.exe'),
    ww2ogg: path.join(toolsDir, 'ww2ogg.exe'),
    ww2oggCodebooks: path.join(toolsDir, 'packed_codebooks_aoTuV_603.bin'),
    revorb: path.join(toolsDir, 'revorb.exe'),
    ffmpeg: path.join(toolsDir, 'ffmpeg.exe'),
    quickbms: path.join(toolsDir, 'quickbms.exe'),
    wavescanBms: path.join(toolsDir, 'wavescan.bms'),
    defaultWwnames: path.join(toolsDir, 'wwnames-default.txt'),
  };
}

function parseMajorVersion(versionLabel: string): number {
  const m = versionLabel.match(/(20\d{2})\.(\d+)/);
  if (!m) return 0;
  return Number(m[1]) * 10 + Number(m[2]);
}

function inspectWwiseDir(rootDir: string): WwiseCliInstall | null {
  const binDir = path.join(rootDir, 'Authoring', 'x64', 'Release', 'bin');
  const consoleExe = path.join(binDir, 'WwiseConsole.exe');
  const cliExe = path.join(binDir, 'WwiseCLI.exe');

  let executablePath: string | null = null;
  let kind: 'console' | 'cli' = 'console';
  if (fs.existsSync(consoleExe)) {
    executablePath = consoleExe;
    kind = 'console';
  } else if (fs.existsSync(cliExe)) {
    executablePath = cliExe;
    kind = 'cli';
  } else {
    return null;
  }

  const baseName = path.basename(rootDir);
  const verMatch = baseName.match(/Wwise[\s._-]*([\d.]+)/i);
  const version = verMatch ? verMatch[1] : baseName;
  const verScore = parseMajorVersion(version);

  return {
    id: executablePath.toLowerCase(),
    version,
    executablePath,
    kind,
    supportsVorbis: true,
    // WEM Opus was introduced in Wwise 2019.2 (20192)
    supportsOpus: kind === 'console' || verScore >= 20192 || verScore === 0,
  };
}

/**
 * Auto-discovers all Audiokinetic Wwise installations (WwiseConsole.exe / WwiseCLI.exe)
 * on the local machine across %WWISEROOT% and standard Audiokinetic directories.
 */
export function discoverWwiseInstalls(extraPaths: string[] = []): WwiseCliInstall[] {
  const seen = new Set<string>();
  const installs: WwiseCliInstall[] = [];

  const addInstall = (inst: WwiseCliInstall | null) => {
    if (!inst || seen.has(inst.id)) return;
    seen.add(inst.id);
    installs.push(inst);
  };

  for (const p of extraPaths) {
    if (!p) continue;
    if (fs.existsSync(p) && p.toLowerCase().endsWith('.exe')) {
      const lower = path.basename(p).toLowerCase();
      const kind: 'console' | 'cli' = lower.includes('console') ? 'console' : 'cli';
      const parentVersionMatch = p.match(/Wwise[\s._-]*([\d.]+)/i);
      const version = parentVersionMatch ? parentVersionMatch[1] : 'Custom';
      addInstall({
        id: p.toLowerCase(),
        version,
        executablePath: p,
        kind,
        supportsVorbis: true,
        supportsOpus: kind === 'console' || parseMajorVersion(version) >= 20192 || version === 'Custom',
      });
    } else if (fs.existsSync(p)) {
      addInstall(inspectWwiseDir(p));
    }
  }

  const envRoots = [process.env.WWISEROOT, process.env.WWISESDK].filter(
    (v): v is string => Boolean(v)
  );
  for (const root of envRoots) {
    addInstall(inspectWwiseDir(root));
  }

  const searchBases = [
    'C:\\Program Files (x86)\\Audiokinetic',
    'C:\\Program Files\\Audiokinetic',
    'D:\\Program Files (x86)\\Audiokinetic',
    'D:\\Audiokinetic',
  ];

  for (const base of searchBases) {
    if (!fs.existsSync(base)) continue;
    try {
      const entries = fs.readdirSync(base, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        addInstall(inspectWwiseDir(path.join(base, entry.name)));
      }
    } catch {
      // ignore permission errors
    }
  }

  // Sort newest versions first
  installs.sort((a, b) => parseMajorVersion(b.version) - parseMajorVersion(a.version));
  return installs;
}

export interface HashDictStatusInfo {
  entryCount: number;
  userPaths: string[];
}

export function getToolStatus(
  selectedWwisePath: string | null = null,
  hashDictInfo?: HashDictStatusInfo
): ToolStatus {
  const tools = getResolvedTools();
  const wwiseInstalls = discoverWwiseInstalls(selectedWwisePath ? [selectedWwisePath] : []);
  const effectiveSelected =
    selectedWwisePath && fs.existsSync(selectedWwisePath)
      ? selectedWwisePath
      : wwiseInstalls[0]?.executablePath ?? null;

  return {
    toolsDir: tools.toolsDir,
    vgmstreamAvailable: fs.existsSync(tools.vgmstreamCli),
    ww2oggAvailable:
      fs.existsSync(tools.ww2ogg) && fs.existsSync(tools.ww2oggCodebooks),
    revorbAvailable: fs.existsSync(tools.revorb),
    ffmpegAvailable: fs.existsSync(tools.ffmpeg),
    quickbmsAvailable:
      fs.existsSync(tools.quickbms) && fs.existsSync(tools.wavescanBms),
    wwiseInstalls,
    selectedWwisePath: effectiveSelected,
    defaultHashDictAvailable: fs.existsSync(tools.defaultWwnames),
    hashDictEntryCount: hashDictInfo?.entryCount ?? 0,
    userHashDictPaths: hashDictInfo?.userPaths ?? [],
  };
}
