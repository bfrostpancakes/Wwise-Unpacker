import fs from 'node:fs';

const FNV1_32_OFFSET = 0x811c9dc5;
const FNV1_32_PRIME = 0x01000193;

/**
 * Standard Audiokinetic Wwise 32-bit FNV-1 hash (lowercased ASCII input,
 * multiply-then-XOR). Used for SoundBank, Event, Bus, Switch, State, and GameParameter IDs.
 */
export function fnv1Hash32(input: string): number {
  let hash = FNV1_32_OFFSET;
  const lower = input.toLowerCase();
  for (let i = 0; i < lower.length; i++) {
    const code = lower.charCodeAt(i);
    // Wwise hashes single-byte ASCII/UTF-8 bytes; clamp non-ASCII defensively
    const byte = code <= 0xff ? code : code & 0xff;
    hash = Math.imul(hash, FNV1_32_PRIME);
    hash = (hash ^ byte) >>> 0;
  }
  return hash >>> 0;
}

/**
 * Parses wwiser-compatible `wwnames.txt` wordlists into a Map<fnv1Hash32, displayName>.
 * Ignores blank lines and `#` / `//` / `;` comments. Supports both plain names
 * (`Play_Weapon_Pistol_Fire`) and optional explicit `id: name` / `0xHEX: name` lines.
 */
export function parseWwnamesText(content: string): Map<number, string> {
  const map = new Map<number, string>();
  const lines = content.split(/\r?\n/);

  for (let rawLine of lines) {
    // Strip UTF-8 BOM on first line if present
    if (rawLine.charCodeAt(0) === 0xfeff) {
      rawLine = rawLine.slice(1);
    }

    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    if (
      trimmed.startsWith('#') ||
      trimmed.startsWith('//') ||
      trimmed.startsWith(';')
    ) {
      continue;
    }

    // Strip optional inline comment preceded by whitespace
    const commentIdx = trimmed.search(/\s+(?:#|\/\/)/);
    const cleaned = (commentIdx >= 0 ? trimmed.slice(0, commentIdx) : trimmed).trim();
    if (!cleaned) continue;

    // Support explicit "123456789: Name" or "0x12345678: Name" lines (e.g. wwiser dumps)
    const explicitMatch = cleaned.match(/^(?:(0x[0-9a-fA-F]{1,8})|(\d{1,10}))\s*[:=]\s*(.+)$/);
    if (explicitMatch) {
      const explicitId = explicitMatch[1]
        ? parseInt(explicitMatch[1], 16) >>> 0
        : Number(explicitMatch[2]) >>> 0;
      const name = explicitMatch[3].trim();
      if (name && Number.isSafeInteger(explicitId)) {
        map.set(explicitId, name);
        // Also index by computed FNV-1 hash in case the explicit ID was a bank/event alias
        const computed = fnv1Hash32(name);
        if (!map.has(computed)) {
          map.set(computed, name);
        }
      }
      continue;
    }

    const hash = fnv1Hash32(cleaned);
    if (!map.has(hash)) {
      map.set(hash, cleaned);
    }
  }

  return map;
}

export class HashDictionary {
  private map = new Map<number, string>();
  private files: string[] = [];

  clear(): void {
    this.map.clear();
    this.files = [];
  }

  get size(): number {
    return this.map.size;
  }

  get loadedFiles(): string[] {
    return [...this.files];
  }

  lookup(id: number | undefined): string | undefined {
    if (id === undefined || id === 0) return undefined;
    return this.map.get(id >>> 0);
  }

  addEntries(entries: Map<number, string>, overwrite = false): number {
    let added = 0;
    for (const [id, name] of entries.entries()) {
      const key = id >>> 0;
      if (overwrite || !this.map.has(key)) {
        this.map.set(key, name);
        added++;
      }
    }
    return added;
  }

  addWordlistFile(filePath: string, overwrite = true): number {
    if (!filePath || !fs.existsSync(filePath)) return 0;
    try {
      const text = fs.readFileSync(filePath, 'utf8');
      const parsed = parseWwnamesText(text);
      const count = this.addEntries(parsed, overwrite);
      if (!this.files.some((f) => f.toLowerCase() === filePath.toLowerCase())) {
        this.files.push(filePath);
      }
      return count;
    } catch {
      return 0;
    }
  }
}
