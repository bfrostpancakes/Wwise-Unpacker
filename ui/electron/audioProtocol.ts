import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';

export interface ByteRange {
  start: number;
  end: number;
}

export function getAudioMimeType(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  switch (ext) {
    case '.wav':
      return 'audio/wav';
    case '.ogg':
      return 'audio/ogg';
    case '.mp3':
      return 'audio/mpeg';
    case '.flac':
      return 'audio/flac';
    case '.m4a':
    case '.aac':
      return 'audio/mp4';
    case '.opus':
      return 'audio/opus';
    default:
      return 'application/octet-stream';
  }
}

/**
 * Parses a single HTTP `Range: bytes=...` header against `totalSize`.
 * Returns `null` if no valid Range header is provided, `'unsatisfiable'` if out of bounds,
 * or `{ start, end }` (inclusive byte indices).
 */
export function parseByteRange(
  rangeHeader: string | null,
  totalSize: number
): ByteRange | 'unsatisfiable' | null {
  if (!rangeHeader) return null;
  const match = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader.trim());
  if (!match) return null;

  const [, rawStart, rawEnd] = match;
  if (!rawStart && !rawEnd) return 'unsatisfiable';
  if (totalSize <= 0) return 'unsatisfiable';

  let start: number;
  let end: number;

  if (!rawStart) {
    // Suffix byte range: bytes=-N (last N bytes)
    const suffixLen = Number(rawEnd);
    if (!Number.isSafeInteger(suffixLen) || suffixLen <= 0) return 'unsatisfiable';
    start = Math.max(0, totalSize - suffixLen);
    end = totalSize - 1;
  } else {
    start = Number(rawStart);
    end = rawEnd ? Number(rawEnd) : totalSize - 1;
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end)) return 'unsatisfiable';
    if (start < 0 || start >= totalSize || end < start) return 'unsatisfiable';
    if (end >= totalSize) end = totalSize - 1;
  }

  return { start, end };
}

/**
 * Resolves the local file path from a `wwise-audio://play?path=...` URL without
 * double-decoding paths that legitimately contain `%` characters.
 */
export function resolveAudioProtocolPath(requestUrl: string): string {
  const url = new URL(requestUrl);
  const raw = url.searchParams.get('path') ?? '';
  if (!raw) return '';
  if (fs.existsSync(raw)) return raw;
  if (raw.includes('%')) {
    try {
      const decoded = decodeURIComponent(raw);
      if (fs.existsSync(decoded)) return decoded;
    } catch {
      // ignore invalid percent sequences
    }
  }
  return raw;
}

/**
 * Creates a standards-compliant streaming Fetch Response (supporting 200 OK,
 * 206 Partial Content, and 416 Range Not Satisfiable) for local audio playback
 * inside Chromium's `<audio>` element over Electron's custom protocol.
 */
export function createAudioFileResponse(
  filePath: string,
  rangeHeader: string | null
): Response {
  if (!filePath || !fs.existsSync(filePath)) {
    return new Response('Audio file not found', { status: 404 });
  }

  const stat = fs.statSync(filePath);
  if (!stat.isFile()) {
    return new Response('Audio file not found', { status: 404 });
  }

  const totalSize = stat.size;
  const mime = getAudioMimeType(filePath);

  if (totalSize === 0) {
    return new Response(null, {
      status: 200,
      headers: {
        'Content-Type': mime,
        'Content-Length': '0',
        'Accept-Ranges': 'bytes',
      },
    });
  }

  const parsedRange = parseByteRange(rangeHeader, totalSize);
  if (parsedRange === 'unsatisfiable') {
    return new Response('Range Not Satisfiable', {
      status: 416,
      headers: {
        'Content-Range': `bytes */${totalSize}`,
        'Accept-Ranges': 'bytes',
      },
    });
  }

  if (parsedRange) {
    const { start, end } = parsedRange;
    const chunkLength = end - start + 1;
    const stream = Readable.toWeb(
      fs.createReadStream(filePath, { start, end })
    ) as unknown as ReadableStream;
    return new Response(stream, {
      status: 206,
      headers: {
        'Content-Type': mime,
        'Content-Length': String(chunkLength),
        'Content-Range': `bytes ${start}-${end}/${totalSize}`,
        'Accept-Ranges': 'bytes',
      },
    });
  }

  const stream = Readable.toWeb(fs.createReadStream(filePath)) as unknown as ReadableStream;
  return new Response(stream, {
    status: 200,
    headers: {
      'Content-Type': mime,
      'Content-Length': String(totalSize),
      'Accept-Ranges': 'bytes',
    },
  });
}
