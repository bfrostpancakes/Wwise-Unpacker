import { WwiseContainerKind } from '../../shared/types';

export interface HircSoundNode {
  objectId: number;
  bankId: number;
  bankVersion: number;
  sourceIds: number[];
  directParentId: number;
  overrideBusId: number;
  isMusicTrack: boolean;
}

export interface HircContainerNode {
  objectId: number;
  bankId: number;
  kind: WwiseContainerKind;
  directParentId: number;
  overrideBusId: number;
  childIds: number[];
}

export interface HircActionNode {
  objectId: number;
  actionType: number;
  isPlayAction: boolean;
  targetObjectId: number;
}

export interface HircEventNode {
  objectId: number;
  actionIds: number[];
}

export interface BankHircGraph {
  bankId: number;
  bankVersion: number;
  sounds: HircSoundNode[];
  containers: HircContainerNode[];
  actions: HircActionNode[];
  events: HircEventNode[];
  busIds: number[];
}

const HIRC_TYPE_SOUND = 0x02;
const HIRC_TYPE_ACTION = 0x03;
const HIRC_TYPE_EVENT = 0x04;
const HIRC_TYPE_RANSEQ = 0x05;
const HIRC_TYPE_SWITCH = 0x06;
const HIRC_TYPE_ACTOR_MIXER = 0x07;
const HIRC_TYPE_BUS = 0x08;
const HIRC_TYPE_LAYER = 0x09;
const HIRC_TYPE_MUSIC_SEGMENT = 0x0a;
const HIRC_TYPE_MUSIC_TRACK = 0x0b;
const HIRC_TYPE_MUSIC_SWITCH = 0x0c;
const HIRC_TYPE_MUSIC_RANSEQ = 0x0d;

function readU16(buf: Buffer, offset: number, le: boolean): number {
  return le ? buf.readUInt16LE(offset) : buf.readUInt16BE(offset);
}

function readU32(buf: Buffer, offset: number, le: boolean): number {
  return le ? buf.readUInt32LE(offset) : buf.readUInt32BE(offset);
}

function containerKindForType(hircType: number): WwiseContainerKind | null {
  switch (hircType) {
    case HIRC_TYPE_RANSEQ:
      return 'random-seq';
    case HIRC_TYPE_SWITCH:
      return 'switch';
    case HIRC_TYPE_ACTOR_MIXER:
      return 'actor-mixer';
    case HIRC_TYPE_LAYER:
      return 'layer';
    case HIRC_TYPE_MUSIC_SEGMENT:
      return 'music-segment';
    case HIRC_TYPE_MUSIC_SWITCH:
    case HIRC_TYPE_MUSIC_RANSEQ:
      return 'music-container';
    default:
      return null;
  }
}

/**
 * Parses a Wwise `STID` chunk body:
 *   [uiStringType: uint32][uiNumBanks: uint32]
 *   followed by `uiNumBanks` entries of [bankId: uint32][nameLen: uint8][utf8Name].
 */
export function parseStidChunk(buf: Buffer, le: boolean): Map<number, string> {
  const result = new Map<number, string>();
  if (buf.length < 8) return result;

  try {
    const count = readU32(buf, 4, le);
    if (count === 0 || count > 100000) return result;

    let pos = 8;
    for (let i = 0; i < count; i++) {
      if (pos + 5 > buf.length) break;
      const bankId = readU32(buf, pos, le);
      const nameLen = buf[pos + 4];
      pos += 5;
      if (pos + nameLen > buf.length) break;
      const name = buf
        .toString('utf8', pos, pos + nameLen)
        .replace(/\0+$/g, '')
        .trim();
      pos += nameLen;
      if (bankId !== 0 && name) {
        result.set(bankId, name);
      }
    }
  } catch {
    // Graceful degradation on malformed STID
  }
  return result;
}

interface ParsedNodeBase {
  overrideBusId: number;
  directParentId: number;
  endOffset: number;
}

function parseNodeBaseHeader(
  payload: Buffer,
  startOffset: number,
  le: boolean,
  bankVersion: number,
  knownIds: Set<number>,
  busIds: Set<number>
): ParsedNodeBase | null {
  if (startOffset + 10 > payload.length) return null;

  const tryReadAt = (fxStart: number, extraHeaderBytes: number): ParsedNodeBase | null => {
    let pos = fxStart;
    if (pos + 2 > payload.length) return null;
    if (payload[pos] > 1) return null;
    const numFx = payload[pos + 1];
    if (numFx > 16) return null;
    pos += 2;

    if (numFx > 0) {
      if (pos + 1 > payload.length) return null;
      pos += 1 + numFx * (bankVersion >= 145 ? 6 : 7);
    }

    if (bankVersion >= 136 && pos + 2 <= payload.length) {
      if (payload[pos] <= 1 && payload[pos + 1] <= 16) {
        pos += 2 + payload[pos + 1] * 6;
      }
    }

    pos += extraHeaderBytes;
    if (pos + 8 > payload.length) return null;

    return {
      overrideBusId: readU32(payload, pos, le),
      directParentId: readU32(payload, pos + 4, le),
      endOffset: pos + 8,
    };
  };

  const candidateExtras =
    bankVersion === 0
      ? [1, 0, 2]
      : bankVersion <= 89
        ? [0, 1]
        : bankVersion >= 136
          ? [1, 0, 2]
          : [1, 0];

  let best: { parsed: ParsedNodeBase; score: number } | null = null;
  for (const extra of candidateExtras) {
    const res = tryReadAt(startOffset, extra);
    if (!res) continue;

    let score = extra === candidateExtras[0] ? 1 : 0;
    if (res.directParentId !== 0 && knownIds.has(res.directParentId)) score += 10;
    else if (res.directParentId === 0) score += 2;
    if (res.overrideBusId !== 0 && (busIds.has(res.overrideBusId) || knownIds.has(res.overrideBusId))) {
      score += 5;
    } else if (res.overrideBusId === 0) {
      score += 1;
    }

    if (!best || score > best.score) best = { parsed: res, score };
  }

  return best?.parsed ?? null;
}

function extractValidatedChildIds(
  payload: Buffer,
  searchStart: number,
  le: boolean,
  selfId: number,
  knownIds: Set<number>
): number[] {
  if (knownIds.size === 0) return [];
  const start = Math.max(0, searchStart);
  let best: number[] = [];

  for (let pos = start; pos + 8 <= payload.length; pos++) {
    const count = readU32(payload, pos, le);
    if (count < 1 || count > 2048 || pos + 4 + count * 4 > payload.length) continue;

    let valid = true;
    const ids: number[] = [];
    const seen = new Set<number>();
    for (let i = 0; i < count; i++) {
      const cid = readU32(payload, pos + 4 + i * 4, le);
      if (cid === 0 || cid === selfId || !knownIds.has(cid) || seen.has(cid)) {
        valid = false;
        break;
      }
      seen.add(cid);
      ids.push(cid);
    }

    if (valid && ids.length > best.length) {
      best = ids;
      if (ids.length >= 2) break;
    }
  }
  return best;
}

function parseSoundObject(
  objectId: number,
  payload: Buffer,
  le: boolean,
  bankVersion: number,
  bankId: number,
  knownIds: Set<number>,
  busIds: Set<number>
): HircSoundNode | null {
  if (payload.length < 14) return null;

  const ulPluginId = readU32(payload, 0, le);
  const pluginType = ulPluginId & 0x0f;
  const isLegacyLayout = bankVersion > 0 && bankVersion <= 89;

  let sourceId = 0;
  let afterSourceOffset = 0;

  if (isLegacyLayout) {
    if (payload.length < 17) return null;
    const streamType = readU32(payload, 4, le);
    if (streamType > 4) return null;
    sourceId = readU32(payload, 8, le) || readU32(payload, 12, le);
    let pos = streamType !== 2 ? 25 : 17;
    if (pluginType === 2 && pos + 4 <= payload.length) {
      pos += 4 + readU32(payload, pos, le);
    }
    afterSourceOffset = pos;
  } else {
    const streamType = payload[4];
    if (streamType > 4) return null;
    sourceId = readU32(payload, 5, le);
    let pos = 14;
    if (pluginType === 2 && pos + 4 <= payload.length) {
      pos += 4 + readU32(payload, pos, le);
    }
    afterSourceOffset = pos;
  }

  if (sourceId === 0) return null;
  const nodeBase = parseNodeBaseHeader(payload, afterSourceOffset, le, bankVersion, knownIds, busIds);

  return {
    objectId,
    bankId,
    bankVersion,
    sourceIds: [sourceId],
    directParentId: nodeBase?.directParentId ?? 0,
    overrideBusId: nodeBase?.overrideBusId ?? 0,
    isMusicTrack: false,
  };
}

function parseMusicTrackObject(
  objectId: number,
  payload: Buffer,
  le: boolean,
  bankVersion: number,
  bankId: number,
  knownIds: Set<number>,
  busIds: Set<number>
): HircSoundNode | null {
  if (payload.length < 16) return null;
  let pos = bankVersion === 0 || bankVersion >= 90 ? 1 : 0;
  if (pos + 4 > payload.length) return null;
  const numSources = readU32(payload, pos, le);
  if (numSources === 0 || numSources > 256) return null;
  pos += 4;

  const isLegacyLayout = bankVersion > 0 && bankVersion <= 89;
  const sourceIds: number[] = [];

  for (let i = 0; i < numSources; i++) {
    if (isLegacyLayout) {
      if (pos + 17 > payload.length) break;
      const pluginId = readU32(payload, pos, le);
      const streamType = readU32(payload, pos + 4, le);
      if (streamType > 4) break;
      const srcId = readU32(payload, pos + 8, le);
      if (srcId !== 0) sourceIds.push(srcId);
      pos += streamType !== 2 ? 25 : 17;
      if ((pluginId & 0x0f) === 2 && pos + 4 <= payload.length) {
        pos += 4 + readU32(payload, pos, le);
      }
    } else {
      if (pos + 14 > payload.length) break;
      const pluginId = readU32(payload, pos, le);
      const streamType = payload[pos + 4];
      if (streamType > 4) break;
      const srcId = readU32(payload, pos + 5, le);
      if (srcId !== 0) sourceIds.push(srcId);
      pos += 14;
      if ((pluginId & 0x0f) === 2 && pos + 4 <= payload.length) {
        pos += 4 + readU32(payload, pos, le);
      }
    }
  }

  if (sourceIds.length === 0) return null;

  let directParentId = 0;
  let overrideBusId = 0;
  for (let scan = pos; scan + 12 <= payload.length; scan++) {
    const candidateParent = readU32(payload, scan + 4, le);
    if (candidateParent !== 0 && knownIds.has(candidateParent)) {
      const candidateBus = readU32(payload, scan, le);
      if (candidateBus === 0 || busIds.has(candidateBus) || knownIds.has(candidateBus)) {
        overrideBusId = candidateBus;
        directParentId = candidateParent;
        break;
      }
    }
  }

  return {
    objectId,
    bankId,
    bankVersion,
    sourceIds,
    directParentId,
    overrideBusId,
    isMusicTrack: true,
  };
}

function parseEventObject(objectId: number, payload: Buffer, le: boolean): HircEventNode | null {
  if (payload.length < 1) return null;

  const countU8 = payload[0];
  if (1 + countU8 * 4 === payload.length) {
    const actionIds: number[] = [];
    for (let i = 0; i < countU8; i++) actionIds.push(readU32(payload, 1 + i * 4, le));
    return { objectId, actionIds };
  }

  if (payload.length >= 4) {
    const countU32 = readU32(payload, 0, le);
    if (countU32 <= 4096 && 4 + countU32 * 4 === payload.length) {
      const actionIds: number[] = [];
      for (let i = 0; i < countU32; i++) actionIds.push(readU32(payload, 4 + i * 4, le));
      return { objectId, actionIds };
    }
  }
  return null;
}

function parseActionObject(objectId: number, payload: Buffer, le: boolean): HircActionNode | null {
  if (payload.length < 6) return null;
  const actionType = readU16(payload, 0, le);
  const targetObjectId = readU32(payload, 2, le);
  if (targetObjectId === 0) return null;
  const isPlayAction = ((actionType >> 8) & 0xff) === 0x04 || actionType === 0x0004;
  return { objectId, actionType, isPlayAction, targetObjectId };
}

/**
 * Two-pass bounds-checked Wwise HIRC chunk parser. Never throws on unknown/truncated versions.
 */
export function parseHircChunk(
  buf: Buffer,
  le: boolean,
  bankVersion: number,
  bankId: number
): BankHircGraph {
  const empty: BankHircGraph = {
    bankId,
    bankVersion,
    sounds: [],
    containers: [],
    actions: [],
    events: [],
    busIds: [],
  };
  if (buf.length < 4) return empty;
  const itemCount = readU32(buf, 0, le);
  if (itemCount === 0 || itemCount > 500000) return empty;

  const rawObjects: Array<{ type: number; objectId: number; payload: Buffer }> = [];
  const knownIds = new Set<number>();
  const busIds = new Set<number>();

  let pos = 4;
  for (let i = 0; i < itemCount; i++) {
    if (pos + 9 > buf.length) break;
    const type = buf[pos];
    const sectionSize = readU32(buf, pos + 1, le);
    if (sectionSize < 4 || pos + 5 + sectionSize > buf.length) break;
    const objectId = readU32(buf, pos + 5, le);
    const payload = buf.subarray(pos + 9, pos + 5 + sectionSize);
    pos += 5 + sectionSize;

    rawObjects.push({ type, objectId, payload });
    knownIds.add(objectId);
    if (type === HIRC_TYPE_BUS) busIds.add(objectId);
  }

  const sounds: HircSoundNode[] = [];
  const containers: HircContainerNode[] = [];
  const actions: HircActionNode[] = [];
  const events: HircEventNode[] = [];

  for (const obj of rawObjects) {
    try {
      if (obj.type === HIRC_TYPE_EVENT) {
        const ev = parseEventObject(obj.objectId, obj.payload, le);
        if (ev) events.push(ev);
      } else if (obj.type === HIRC_TYPE_ACTION) {
        const act = parseActionObject(obj.objectId, obj.payload, le);
        if (act) actions.push(act);
      } else if (obj.type === HIRC_TYPE_SOUND) {
        const snd = parseSoundObject(
          obj.objectId,
          obj.payload,
          le,
          bankVersion,
          bankId,
          knownIds,
          busIds
        );
        if (snd) sounds.push(snd);
      } else if (obj.type === HIRC_TYPE_MUSIC_TRACK) {
        const mt = parseMusicTrackObject(
          obj.objectId,
          obj.payload,
          le,
          bankVersion,
          bankId,
          knownIds,
          busIds
        );
        if (mt) sounds.push(mt);
      } else {
        const kind = containerKindForType(obj.type);
        if (kind) {
          const nodeBase = parseNodeBaseHeader(obj.payload, 0, le, bankVersion, knownIds, busIds);
          const childIds = extractValidatedChildIds(
            obj.payload,
            nodeBase ? nodeBase.endOffset : 8,
            le,
            obj.objectId,
            knownIds
          );
          containers.push({
            objectId: obj.objectId,
            bankId,
            kind,
            directParentId: nodeBase?.directParentId ?? 0,
            overrideBusId: nodeBase?.overrideBusId ?? 0,
            childIds,
          });
        }
      }
    } catch {
      // Skip malformed individual HIRC object safely
    }
  }

  return { bankId, bankVersion, sounds, containers, actions, events, busIds: Array.from(busIds) };
}


