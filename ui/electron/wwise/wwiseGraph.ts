import { WwiseContext } from '../../shared/types';
import { HashDictionary } from './fnvHash';
import {
  BankHircGraph,
  HircActionNode,
  HircContainerNode,
  HircEventNode,
  HircSoundNode,
} from './hircParser';

export interface WwiseGraphIndex {
  resolveForEntry(params: {
    wemId: number;
    parentBankId?: number;
  }): WwiseContext | undefined;
}

export interface BuildGraphIndexParams {
  graphs: BankHircGraph[];
  stidNames: Map<number, string>;
  bankEmbeddedCounts: Map<number, number>;
  bankVersions: Map<number, number>;
  dictionary?: HashDictionary;
}

function buildAdjacencyMaps(graphs: BankHircGraph[]) {
  const soundsById = new Map<number, HircSoundNode>();
  const soundsByWemId = new Map<number, HircSoundNode[]>();
  const containersById = new Map<number, HircContainerNode>();
  const actionsById = new Map<number, HircActionNode>();
  const eventsById = new Map<number, HircEventNode>();
  const childrenByNodeId = new Map<number, Set<number>>();
  const parentByNodeId = new Map<number, number>();

  const linkParentChild = (parentId: number, childId: number) => {
    if (parentId === 0 || childId === 0 || parentId === childId) return;
    let set = childrenByNodeId.get(parentId);
    if (!set) {
      set = new Set<number>();
      childrenByNodeId.set(parentId, set);
    }
    set.add(childId);
    if (!parentByNodeId.has(childId)) parentByNodeId.set(childId, parentId);
  };

  for (const g of graphs) {
    for (const s of g.sounds) {
      soundsById.set(s.objectId, s);
      for (const srcId of s.sourceIds) {
        const list = soundsByWemId.get(srcId) ?? [];
        if (!list.some((x) => x.objectId === s.objectId && x.bankId === s.bankId)) {
          list.push(s);
          soundsByWemId.set(srcId, list);
        }
      }
      if (s.directParentId !== 0) linkParentChild(s.directParentId, s.objectId);
    }
    for (const c of g.containers) {
      const existing = containersById.get(c.objectId);
      if (!existing || c.childIds.length > existing.childIds.length) {
        containersById.set(c.objectId, c);
      }
      if (c.directParentId !== 0) linkParentChild(c.directParentId, c.objectId);
      for (const cid of c.childIds) linkParentChild(c.objectId, cid);
    }
    for (const a of g.actions) actionsById.set(a.objectId, a);
    for (const e of g.events) eventsById.set(e.objectId, e);
  }

  return {
    soundsById,
    soundsByWemId,
    containersById,
    actionsById,
    eventsById,
    childrenByNodeId,
    parentByNodeId,
  };
}

export function buildWwiseGraphIndex(params: BuildGraphIndexParams): WwiseGraphIndex {
  const { graphs, stidNames, bankEmbeddedCounts, bankVersions, dictionary } = params;
  const m = buildAdjacencyMaps(graphs);

  const eventsByNode = new Map<number, Set<number>>();
  const propagateEvent = (startId: number, eventId: number) => {
    const visited = new Set<number>();
    const stack = [startId];
    while (stack.length > 0) {
      const curr = stack.pop()!;
      if (visited.has(curr) || visited.size > 4096) continue;
      visited.add(curr);
      let set = eventsByNode.get(curr);
      if (!set) {
        set = new Set<number>();
        eventsByNode.set(curr, set);
      }
      set.add(eventId);
      const children = m.childrenByNodeId.get(curr);
      if (children) for (const ch of children) if (!visited.has(ch)) stack.push(ch);
    }
  };

  for (const ev of m.eventsById.values()) {
    const playTargets: number[] = [];
    const otherTargets: number[] = [];
    for (const actId of ev.actionIds) {
      const act = m.actionsById.get(actId);
      if (!act || act.targetObjectId === 0) continue;
      (act.isPlayAction ? playTargets : otherTargets).push(act.targetObjectId);
    }
    for (const tid of playTargets.length > 0 ? playTargets : otherTargets) {
      propagateEvent(tid, ev.objectId);
    }
  }

  const wemsPerContainer = new Map<number, Set<number>>();
  for (const s of m.soundsById.values()) {
    const pid = s.directParentId || m.parentByNodeId.get(s.objectId) || 0;
    if (pid === 0) continue;
    let set = wemsPerContainer.get(pid);
    if (!set) {
      set = new Set<number>();
      wemsPerContainer.set(pid, set);
    }
    for (const srcId of s.sourceIds) set.add(srcId);
  }

  const findBus = (sound: HircSoundNode): number | undefined => {
    if (sound.overrideBusId !== 0) return sound.overrideBusId;
    let curr = sound.directParentId || m.parentByNodeId.get(sound.objectId) || 0;
    const seen = new Set<number>();
    while (curr !== 0 && !seen.has(curr) && seen.size < 32) {
      seen.add(curr);
      const c = m.containersById.get(curr);
      if (c && c.overrideBusId !== 0) return c.overrideBusId;
      curr = (c?.directParentId || m.parentByNodeId.get(curr)) ?? 0;
    }
    return undefined;
  };

  const collectEvents = (sound: HircSoundNode): number[] => {
    const ids = new Set<number>(eventsByNode.get(sound.objectId) ?? []);
    let curr = sound.directParentId || m.parentByNodeId.get(sound.objectId) || 0;
    const seen = new Set<number>();
    while (curr !== 0 && !seen.has(curr) && seen.size < 32) {
      seen.add(curr);
      const anc = eventsByNode.get(curr);
      if (anc) for (const id of anc) ids.add(id);
      curr = (m.containersById.get(curr)?.directParentId || m.parentByNodeId.get(curr)) ?? 0;
    }
    return Array.from(ids);
  };

  return {
    resolveForEntry({ wemId, parentBankId }): WwiseContext | undefined {
      const linked = m.soundsByWemId.get(wemId) ?? [];
      const primary =
        (parentBankId ? linked.find((s) => s.bankId === parentBankId) : undefined) ?? linked[0];
      const bankId = parentBankId ?? primary?.bankId;
      if (!primary && !bankId) return undefined;

      const ctx: WwiseContext = {};
      if (bankId) {
        ctx.bankId = bankId;
        const bName = stidNames.get(bankId) ?? dictionary?.lookup(bankId);
        if (bName) ctx.bankName = bName;
        const ver = bankVersions.get(bankId) ?? primary?.bankVersion;
        if (ver) ctx.bankVersion = ver;
        const embCount = bankEmbeddedCounts.get(bankId);
        if (embCount !== undefined) ctx.bankEmbeddedCount = embCount;
      }

      if (primary) {
        ctx.soundObjectId = primary.objectId;
        const pid = primary.directParentId || m.parentByNodeId.get(primary.objectId) || 0;
        if (pid !== 0) {
          ctx.parentContainerId = pid;
          const pc = m.containersById.get(pid);
          if (pc) ctx.parentContainerType = pc.kind;
          const sibs = wemsPerContainer.get(pid);
          if (sibs && sibs.size > 0) ctx.siblingCount = sibs.size;
        }

        const evSet = new Set<number>(collectEvents(primary));
        for (const s of linked) if (s !== primary) for (const id of collectEvents(s)) evSet.add(id);
        if (evSet.size > 0) {
          ctx.eventIds = Array.from(evSet);
          const names: string[] = [];
          for (const eid of ctx.eventIds) {
            const n = dictionary?.lookup(eid);
            if (n && !names.includes(n)) names.push(n);
          }
          if (names.length > 0) ctx.eventNames = names;
        }

        const busId = findBus(primary);
        if (busId) {
          ctx.busId = busId;
          const bName = dictionary?.lookup(busId);
          if (bName) ctx.busName = bName;
        }
      }

      return Object.keys(ctx).length > 0 ? ctx : undefined;
    },
  };
}

