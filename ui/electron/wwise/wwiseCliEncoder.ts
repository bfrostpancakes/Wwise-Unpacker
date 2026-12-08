import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { ENCODE_PROFILES, EncodeProfileId } from '../../shared/types';
import { ResolvedTools } from './toolPaths';
import { normalizeAudioFileToPcmWav } from './audioDecoder';
import { buildWwisePcmWem, inspectWemBuffer } from './wemInspector';

function execFileAsync(
  command: string,
  args: string[],
  cwd?: string
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    execFile(
      command,
      args,
      { cwd, windowsHide: true, maxBuffer: 16 * 1024 * 1024 },
      (err, stdout, stderr) => {
        if (err) {
          const detail = (stderr || stdout || err.message || '').trim();
          reject(new Error(`${path.basename(command)} failed: ${detail.slice(0, 600)}`));
          return;
        }
        resolve({ stdout, stderr });
      }
    );
  });
}

function escapeXmlAttr(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export function buildConversionSettingsWwu(): string {
  const mkConv = (
    name: string,
    idSuffix: string,
    pluginName: string,
    pluginId: number,
    propsXml = ''
  ) => `        <Conversion Name="${name}" ID="{9B3A8C10-5E41-4F2A-A111-10000000${idSuffix}}">
          <ConversionPluginInfoList>
            <ConversionPluginInfo Platform="Windows">
              <ConversionPlugin Name="" ID="{9B3A8C10-5E41-4F2A-A111-20000000${idSuffix}}" PluginName="${pluginName}" CompanyID="0" PluginID="${pluginId}">${propsXml}</ConversionPlugin>
            </ConversionPluginInfo>
          </ConversionPluginInfoList>
        </Conversion>`;

  const vorbisProps = (q: number) =>
    `\n                <PropertyList><Property Name="QualityFactor" Type="Real32" Value="${q}"/><Property Name="SeekTableGranularity" Type="int32" Value="4096"/></PropertyList>\n              `;
  const opusProps = (kbps: number) =>
    `\n                <PropertyList><Property Name="Quality" Type="int32" Value="${kbps}"/></PropertyList>\n              `;

  return [
    '<?xml version="1.0" encoding="utf-8"?>',
    '<WwiseDocument Type="WorkUnit" ID="{9B3A8C10-5E41-4F2A-A111-100000000001}" SchemaVersion="103">',
    '  <Conversions>',
    '    <WorkUnit Name="Default Work Unit" ID="{9B3A8C10-5E41-4F2A-A111-100000000001}" PersistMode="Standalone">',
    '      <ChildrenList>',
    mkConv('Vorbis_High', '0010', 'Vorbis', 4, vorbisProps(6)),
    mkConv('Vorbis_Max', '0011', 'Vorbis', 4, vorbisProps(8)),
    mkConv('Vorbis_Medium', '0012', 'Vorbis', 4, vorbisProps(4)),
    mkConv('Opus_128', '0020', 'WEM Opus', 20, opusProps(128)),
    mkConv('Opus_96', '0021', 'WEM Opus', 20, opusProps(96)),
    mkConv('Opus_64', '0022', 'WEM Opus', 20, opusProps(64)),
    mkConv('ADPCM_Standard', '0030', 'ADPCM', 2),
    mkConv('PCM_Standard', '0040', 'PCM', 1),
    '      </ChildrenList>',
    '    </WorkUnit>',
    '  </Conversions>',
    '</WwiseDocument>',
    '',
  ].join('\n');
}

export function buildWsourcesXml(
  rootDir: string,
  entries: Array<{ relativeWavPath: string; conversionName: string }>
): string {
  const lines = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<ExternalSourcesList SchemaVersion="1" Root="${escapeXmlAttr(rootDir)}">`,
  ];
  for (const e of entries) {
    lines.push(
      `  <Source Path="${escapeXmlAttr(e.relativeWavPath)}" Conversion="${escapeXmlAttr(
        e.conversionName
      )}" />`
    );
  }
  lines.push('</ExternalSourcesList>', '');
  return lines.join('\n');
}

async function normalizeToPcmWav(
  inputPath: string,
  outWavPath: string,
  tools: ResolvedTools,
  tempDir: string
): Promise<void> {
  await normalizeAudioFileToPcmWav(inputPath, outWavPath, tools, tempDir, {
    sampleRate: 48000,
  });
}

async function ensureWwiseTemplateProject(
  wwiseExePath: string,
  templateRoot: string
): Promise<string> {
  const isConsole = path.basename(wwiseExePath).toLowerCase().includes('console');
  const safeKey = path
    .basename(path.resolve(wwiseExePath, '..', '..', '..', '..', '..'))
    .replace(/[^a-zA-Z0-9._-]/g, '_');
  const projDir = path.join(templateRoot, safeKey);
  const wprojPath = path.join(projDir, 'AudioStudioTemplate.wproj');

  fs.mkdirSync(projDir, { recursive: true });
  if (!fs.existsSync(wprojPath)) {
    const args = isConsole
      ? ['create-new-project', wprojPath, '--platform', 'Windows', '--quiet']
      : [wprojPath, '-CreateNewProject', '-Platform', 'Windows', '-Quiet'];
    await execFileAsync(wwiseExePath, args);
  }

  const convDir = path.join(projDir, 'Conversion Settings');
  fs.mkdirSync(convDir, { recursive: true });
  fs.writeFileSync(
    path.join(convDir, 'Default Work Unit.wwu'),
    buildConversionSettingsWwu(),
    'utf8'
  );
  return wprojPath;
}

export interface BatchEncodeItem {
  key: string;
  inputPath: string;
}

export interface BatchEncodeResult {
  buffers: Map<string, Buffer>;
  encoderUsed: string;
  warnings: string[];
}

export async function encodeBatchToWem(
  items: BatchEncodeItem[],
  profileId: EncodeProfileId,
  wwiseExePath: string | null,
  tools: ResolvedTools,
  workDir: string
): Promise<BatchEncodeResult> {
  const buffers = new Map<string, Buffer>();
  const warnings: string[] = [];
  const needsEncoding: BatchEncodeItem[] = [];

  for (const item of items) {
    const ext = path.extname(item.inputPath).toLowerCase();
    if (ext === '.wem') {
      const raw = fs.readFileSync(item.inputPath);
      if (inspectWemBuffer(raw, raw.length).isValid) {
        buffers.set(item.key, raw);
        continue;
      }
      warnings.push(
        `${path.basename(item.inputPath)} had invalid WEM header; re-encoding with selected codec.`
      );
    }
    needsEncoding.push(item);
  }

  if (needsEncoding.length === 0) {
    return { buffers, encoderUsed: 'Direct .WEM Passthrough', warnings };
  }

  const profile = ENCODE_PROFILES.find((p) => p.id === profileId) ?? ENCODE_PROFILES[0];
  const hasWwise = Boolean(wwiseExePath && fs.existsSync(wwiseExePath));

  if (profile.requiresWwiseCli && !hasWwise) {
    throw new Error(
      `Profile "${profile.label}" requires Audiokinetic Wwise (WwiseConsole.exe / WwiseCLI.exe). ` +
        'Install Wwise via Audiokinetic Launcher, point Settings to WwiseConsole.exe, ' +
        'or choose "Built-in Wwise PCM (Zero-Install Fallback)".'
    );
  }

  const stageWavDir = path.join(workDir, 'wav_in');
  const stageWemDir = path.join(workDir, 'wem_out');
  fs.mkdirSync(stageWavDir, { recursive: true });
  fs.mkdirSync(stageWemDir, { recursive: true });

  const stagedFiles: Array<{ key: string; relWav: string; absWav: string; baseName: string }> = [];
  const normalizeTmpDir = path.join(workDir, 'norm_tmp');
  for (let i = 0; i < needsEncoding.length; i++) {
    const item = needsEncoding[i];
    const baseName = `track_${i}`;
    const relWav = `${baseName}.wav`;
    const absWav = path.join(stageWavDir, relWav);
    await normalizeToPcmWav(item.inputPath, absWav, tools, normalizeTmpDir);
    stagedFiles.push({ key: item.key, relWav, absWav, baseName });
  }

  if (!profile.requiresWwiseCli || !wwiseExePath) {
    for (const s of stagedFiles) {
      buffers.set(s.key, buildWwisePcmWem(fs.readFileSync(s.absWav)));
    }
    return {
      buffers,
      encoderUsed: 'Built-in Wwise PCM (FFmpeg + 0xFFFE WEM)',
      warnings,
    };
  }

  const templateRoot = path.join(tools.toolsDir, 'WwiseTemplate');
  const wprojPath = await ensureWwiseTemplateProject(wwiseExePath, templateRoot);
  const wsourcesPath = path.join(workDir, 'batch.wsources');
  const convName = profile.wwiseShareSetName ?? 'Vorbis_High';

  fs.writeFileSync(
    wsourcesPath,
    buildWsourcesXml(
      stageWavDir,
      stagedFiles.map((s) => ({ relativeWavPath: s.relWav, conversionName: convName }))
    ),
    'utf8'
  );

  const isConsole = path.basename(wwiseExePath).toLowerCase().includes('console');
  const args = isConsole
    ? [
        'convert-external-source',
        wprojPath,
        '--platform',
        'Windows',
        '--source-file',
        wsourcesPath,
        '--output',
        stageWemDir,
        '--quiet',
      ]
    : [
        wprojPath,
        '-ConvertExternalSources',
        wsourcesPath,
        '-ExternalSourcesOutput',
        stageWemDir,
        '-Platform',
        'Windows',
        '-Quiet',
      ];

  await execFileAsync(wwiseExePath, args);

  for (const s of stagedFiles) {
    const candidates = [
      path.join(stageWemDir, 'Windows', `${s.baseName}.wem`),
      path.join(stageWemDir, `${s.baseName}.wem`),
    ];
    const found = candidates.find((c) => fs.existsSync(c));
    if (!found) {
      throw new Error(
        `Wwise CLI did not output ${s.baseName}.wem for "${convName}". ` +
          'For Wwise Opus, ensure Wwise 2019.2 or newer is selected.'
      );
    }
    buffers.set(s.key, fs.readFileSync(found));
  }

  return {
    buffers,
    encoderUsed: `${path.basename(wwiseExePath)} (${convName})`,
    warnings,
  };
}
