import { TT_TRACKS, type TtStyle, type TtTrack } from "./teamTrials";
import type { TeamSimResponse } from "./ttSim";

export interface SimProgress {
  stage: 'loading' | 'round1' | 'round2' | 'verifying' | 'done';
  label: string;
  pct: number;
}

class WorkerHandle {
  private worker: Worker;
  private nextId = 1;
  private pending = new Map<number, { resolve: (v: string) => void; reject: (e: Error) => void }>();
  private terminated = false;
  private onCrash?: () => void;

  constructor(onCrash?: () => void) {
    this.onCrash = onCrash;
    this.worker = new Worker(new URL('../workers/ttSim.worker.ts', import.meta.url), { type: 'module' });
    this.worker.onmessage = (ev: MessageEvent) => {
      const { id, ok, result, error } = ev.data;
      const p = this.pending.get(id);
      if (!p) return;
      this.pending.delete(id);
      if (ok) p.resolve(result);
      else p.reject(new Error(error || 'Race simulation error'));
    };
    const handleCrash = (message: string) => {
      if (this.terminated) return;
      this.rejectAll(message);
      this.onCrash?.();
    };
    this.worker.onerror = (ev) => {
      handleCrash(ev.message || 'Worker crashed');
    };
    this.worker.onmessageerror = () => {
      handleCrash('Worker message deserialization failed');
    };
  }

  private rejectAll(message: string) {
    if (this.pending.size === 0) return;
    const err = new Error(message);
    for (const [, p] of this.pending) p.reject(err);
    this.pending.clear();
  }

  call(type: string, payload: unknown, transfer?: Transferable[]): Promise<string> {
    if (this.terminated) {
      return Promise.reject(new Error('Worker terminated'));
    }
    return new Promise((resolve, reject) => {
      const id = this.nextId++;
      this.pending.set(id, { resolve, reject });
      this.worker.postMessage({ id, type, payload }, transfer ?? []);
    });
  }

  terminate(reason = 'Worker terminated') {
    if (this.terminated) return;
    this.terminated = true;
    this.rejectAll(reason);
    this.worker.terminate();
  }
}

export type WorkerEnvInfo = {
  hardwareConcurrency?: number;
  userAgent?: string;
  maxTouchPoints?: number;
  deviceMemory?: number;
};

export function computeWorkerCount(env?: WorkerEnvInfo): number {
  const nav =
    typeof navigator !== 'undefined'
      ? (navigator as Navigator & { deviceMemory?: number })
      : undefined;
  const hw = env?.hardwareConcurrency ?? nav?.hardwareConcurrency ?? 4;
  const ua = env?.userAgent ?? nav?.userAgent ?? '';
  const maxTouchPoints = env?.maxTouchPoints ?? nav?.maxTouchPoints ?? 0;
  const deviceMemory = env?.deviceMemory ?? nav?.deviceMemory;

  const isMobileUa =
    /Mobi|Android|iPhone|iPod|iPad/i.test(ua) ||
    (/Macintosh/i.test(ua) && maxTouchPoints > 1);
  if (isMobileUa) {
    return Math.max(2, Math.min(hw, 2));
  }
  if (typeof deviceMemory === 'number' && deviceMemory <= 2) {
    return Math.max(2, Math.min(hw, 2));
  }
  if (maxTouchPoints > 0 || (typeof deviceMemory === 'number' && deviceMemory <= 4)) {
    return Math.max(2, Math.min(hw, 4));
  }
  return Math.max(2, Math.min(hw, 8));
}

let poolPromise: Promise<WorkerHandle[]> | null = null;
let poolGeneration = 0;

export function resetWasmWorkerPool(reason = 'Worker pool reset'): void {
  poolGeneration++;
  const prev = poolPromise;
  poolPromise = null;
  if (prev) {
    void prev
      .then((workers) => {
        for (const w of workers) w.terminate(reason);
      })
      .catch(() => {
        // already handled during pool initialization
      });
  }
}

function assetUrl(relPath: string): string {
  const base = (import.meta as any).env?.BASE_URL ?? '/';
  return new URL(relPath.replace(/^\//, ''), new URL(base, window.location.href)).toString();
}

async function ensureGzipBytes(raw: Uint8Array): Promise<Uint8Array> {
  if (raw.length >= 2 && raw[0] === 0x1f && raw[1] === 0x8b) {
    return raw;
  }
  // Browsers transparently gunzip responses served with Content-Encoding: gzip (e.g. vite preview)
  if (typeof CompressionStream === 'undefined') {
    throw new Error('Unable to decode race data in this browser');
  }
  const copy = new Uint8Array(raw.byteLength);
  copy.set(raw);
  const stream = new Blob([copy.buffer]).stream().pipeThrough(new CompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

async function getPool(onProgress?: (p: SimProgress) => void): Promise<WorkerHandle[]> {
  if (!poolPromise) {
    const generation = ++poolGeneration;
    let createdWorkers: WorkerHandle[] = [];
    const resetThisPool = () => {
      if (poolGeneration === generation) {
        poolPromise = null;
      }
      for (const w of createdWorkers) w.terminate('Worker crashed');
    };
    poolPromise = (async () => {
      onProgress?.({ stage: 'loading', label: 'Loading race data (~3.8 MB, first run only)…', pct: 5 });
      const wasmJsUrl = assetUrl('wasm/uma_tt_sim_wasm.js');
      const wasmBgUrl = assetUrl('wasm/uma_tt_sim_wasm_bg.wasm');
      const dataUrl = assetUrl('wasm/tt_sim_data.bin.gz');

      const resp = await fetch(dataUrl);
      if (!resp.ok) throw new Error(`Failed to fetch race data (${resp.status})`);
      const dataBytes = await ensureGzipBytes(new Uint8Array(await resp.arrayBuffer()));

      const count = computeWorkerCount();
      createdWorkers = Array.from({ length: count }, () => new WorkerHandle(resetThisPool));

      // Stagger worker initialization in pairs to avoid a cold-start WASM memory/CPU spike
      for (let i = 0; i < createdWorkers.length; i += 2) {
        await Promise.all(
          createdWorkers.slice(i, i + 2).map((w) => {
            const copy = dataBytes.slice();
            return w.call('init', { wasmJsUrl, wasmBgUrl, dataBuffer: copy.buffer }, [copy.buffer]);
          }),
        );
      }
      return createdWorkers;
    })().catch((err) => {
      for (const w of createdWorkers) w.terminate('Worker pool initialization failed');
      if (poolGeneration === generation) {
        poolPromise = null;
      }
      throw err;
    });
  }
  return poolPromise;
}

function shardJobs<T>(items: T[], numShards: number): T[][] {
  const shards: T[][] = Array.from({ length: Math.min(numShards, items.length) }, () => []);
  items.forEach((item, idx) => shards[idx % shards.length].push(item));
  return shards;
}

export type CandidateScoreItem = {
  track: TtTrack;
  veteranId: number;
  style: number;
  avgPts: number;
};

type SlotEntry = { veteranId: number; style: TtStyle; isAce: boolean };
export type SolvedFinalist = { totalRating: number; slots: Record<TtTrack, SlotEntry[]> };

const STYLE_BY_NUM: Record<number, TtStyle> = {
  1: "front",
  2: "pace",
  3: "late",
  4: "end",
};

function styleToNum(st: string | undefined): number | null {
  if (!st) return null;
  switch (st.toLowerCase()) {
    case "front":
    case "nige":
    case "1":
      return 1;
    case "pace":
    case "senko":
    case "2":
      return 2;
    case "late":
    case "sashi":
    case "3":
      return 3;
    case "end":
    case "oikomi":
    case "4":
      return 4;
    default:
      return null;
  }
}

/**
 * Solve top 3 disjoint finalist 15-Uma teams from Round 2 candidate simulation scores.
 * Deduplicates per-track squads by character-set and searches most-constrained tracks first,
 * cleanly falling back to partial tracks (<3 runners) when a small roster lacks enough characters.
 */
export function solveFinalistsFromR2(
  req: {
    veterans: Array<{ id: number; charaId: number; rankScore: number }>;
    allowDupStyle?: boolean;
    locks?: Array<{ track: string; veteranId: number; style?: string }>;
  },
  r2Scores: CandidateScoreItem[],
): SolvedFinalist[] {
  const vetMap = new Map(req.veterans.map((v) => [v.id, v]));
  const allowDupStyle = req.allowDupStyle !== false;
  const locksByTrack = new Map<TtTrack, Array<{ track: string; veteranId: number; style?: string }>>();
  for (const lk of req.locks ?? []) {
    const tr = lk.track as TtTrack;
    if (!TT_TRACKS.includes(tr)) continue;
    const arr = locksByTrack.get(tr) ?? [];
    arr.push(lk);
    locksByTrack.set(tr, arr);
  }

  type Cand = { veteranId: number; charaId: number; rankScore: number; style: number; avgPts: number };
  const candsByTrack = new Map<TtTrack, Cand[]>();

  for (const t of TT_TRACKS) {
    const raw = r2Scores.filter((c) => c.track === t);
    const trackLocks = locksByTrack.get(t) ?? [];
    const isLockedCand = (c: Cand) =>
      trackLocks.some((lk) => {
        if (lk.veteranId !== c.veteranId) return false;
        const reqSt = styleToNum(lk.style);
        return reqSt === null || reqSt === c.style;
      });
    const sorted = raw
      .map((c) => {
        const v = vetMap.get(c.veteranId);
        if (!v) return null;
        return {
          veteranId: v.id,
          charaId: v.charaId,
          rankScore: v.rankScore,
          style: c.style,
          avgPts: c.avgPts,
        };
      })
      .filter((x): x is Cand => x !== null)
      .sort((a, b) => b.avgPts - a.avgPts);

    // Always retain locked entries first so a locked candidate ranked outside top 24 is never dropped
    const bestPerCharStyle = new Set<string>();
    const filtered: Cand[] = [];
    for (const c of sorted) {
      if (isLockedCand(c)) {
        bestPerCharStyle.add(`${c.charaId}:${c.style}`);
        filtered.push(c);
      }
    }
    let nonLockedCount = 0;
    for (const c of sorted) {
      if (isLockedCand(c)) continue;
      const csKey = `${c.charaId}:${c.style}`;
      if (!bestPerCharStyle.has(csKey)) {
        bestPerCharStyle.add(csKey);
        filtered.push(c);
        nonLockedCount++;
        if (nonLockedCount >= 24) break;
      }
    }
    candsByTrack.set(t, filtered);
  }

  type Squad = { items: Cand[]; score: number; ratingSum: number; charaKey: string };

  function buildTrackSquads(track: TtTrack, sizes: number[], enforceDup: boolean): Squad[] {
    const cands = candsByTrack.get(track) ?? [];
    const locks = locksByTrack.get(track) ?? [];
    const n = cands.length;
    const rawSquads: Squad[] = [];

    const matchesLocks = (items: Cand[]) =>
      locks.every((lk) => {
        const reqSt = styleToNum(lk.style);
        return items.some((c) => c.veteranId === lk.veteranId && (reqSt === null || c.style === reqSt));
      });

    const pushIfValid = (items: Cand[]) => {
      if (enforceDup && items.length === 3) {
        if (items[0].style === items[1].style || items[0].style === items[2].style || items[1].style === items[2].style) {
          return;
        }
      }
      if (!matchesLocks(items)) return;
      const stylesSet = new Set(items.map((x) => x.style));
      const styleBonus = stylesSet.size === 3 ? 3000 : stylesSet.size === 2 ? 1000 : 0;
      const sumPts = items.reduce((s, x) => s + x.avgPts, 0);
      const maxPts = items.reduce((m, x) => Math.max(m, x.avgPts), 0);
      const ratingSum = items.reduce((s, x) => s + x.rankScore, 0);
      const missPenalty = (3 - items.length) * 50000;
      const score = sumPts + maxPts * 0.1 + styleBonus + ratingSum * 0.14 - missPenalty;
      const charaKey = items.map((x) => x.charaId).sort((a, b) => a - b).join(",");
      rawSquads.push({ items, score, ratingSum, charaKey });
    };

    for (const sz of sizes) {
      if (sz === 3 && n >= 3) {
        for (let i = 0; i < n; i++) {
          for (let j = i + 1; j < n; j++) {
            if (cands[i].charaId === cands[j].charaId) continue;
            for (let k = j + 1; k < n; k++) {
              if (cands[k].charaId === cands[i].charaId || cands[k].charaId === cands[j].charaId) continue;
              pushIfValid([cands[i], cands[j], cands[k]]);
            }
          }
        }
      } else if (sz === 2 && n >= 2) {
        for (let i = 0; i < n; i++) {
          for (let j = i + 1; j < n; j++) {
            if (cands[i].charaId === cands[j].charaId) continue;
            pushIfValid([cands[i], cands[j]]);
          }
        }
      } else if (sz === 1 && n >= 1) {
        for (let i = 0; i < n; i++) {
          pushIfValid([cands[i]]);
        }
      } else if (sz === 0 && locks.length === 0) {
        rawSquads.push({ items: [], score: -150000, ratingSum: 0, charaKey: "" });
      }
    }

    rawSquads.sort((a, b) => b.score - a.score);
    const seenKeys = new Set<string>();
    const deduped: Squad[] = [];
    for (const sq of rawSquads) {
      if (!seenKeys.has(sq.charaKey)) {
        seenKeys.add(sq.charaKey);
        deduped.push(sq);
        if (deduped.length >= 36) break;
      }
    }
    return deduped;
  }

  function searchTeams(squadMap: Map<TtTrack, Squad[]>): SolvedFinalist[] {
    const order = [...TT_TRACKS].sort((a, b) => (squadMap.get(a)?.length ?? 0) - (squadMap.get(b)?.length ?? 0));
    const maxRem: number[] = new Array(6).fill(0);
    for (let idx = 4; idx >= 0; idx--) {
      const topScore = squadMap.get(order[idx])?.[0]?.score ?? 0;
      maxRem[idx] = maxRem[idx + 1] + topScore;
    }

    const bestTeams: Array<{ score: number; picked: Map<TtTrack, Squad> }> = [];
    const usedCharas = new Set<number>();
    const current = new Map<TtTrack, Squad>();
    let nodesVisited = 0;
    const MAX_DFS_NODES = 2_000_000;

    function dfs(idx: number, curScore: number) {
      if (nodesVisited >= MAX_DFS_NODES) return;
      nodesVisited++;
      if (bestTeams.length >= 3 && curScore + maxRem[idx] <= bestTeams[bestTeams.length - 1].score) {
        return;
      }
      if (idx === 5) {
        bestTeams.push({ score: curScore, picked: new Map(current) });
        bestTeams.sort((a, b) => b.score - a.score);
        if (bestTeams.length > 3) bestTeams.length = 3;
        return;
      }
      const track = order[idx];
      const list = squadMap.get(track) ?? [];
      for (const sq of list) {
        if (sq.items.some((c) => usedCharas.has(c.charaId))) continue;
        for (const c of sq.items) usedCharas.add(c.charaId);
        current.set(track, sq);
        dfs(idx + 1, curScore + sq.score);
        current.delete(track);
        for (const c of sq.items) usedCharas.delete(c.charaId);
      }
    }

    dfs(0, 0);
    return bestTeams.map((team) => {
      let totalRating = 0;
      const slots = {} as Record<TtTrack, SlotEntry[]>;
      for (const t of TT_TRACKS) {
        const sq = team.picked.get(t);
        const items = sq?.items ?? [];
        totalRating += sq?.ratingSum ?? 0;
        let bestIdx = 0;
        for (let i = 1; i < items.length; i++) {
          if (items[i].avgPts > items[bestIdx].avgPts) bestIdx = i;
        }
        slots[t] = items.map((c, i) => ({
          veteranId: c.veteranId,
          style: STYLE_BY_NUM[c.style] ?? "pace",
          isAce: i === bestIdx,
        }));
      }
      return { totalRating, slots };
    });
  }

  // Pass 1: Ideal full-size squads per track (respecting allowDupStyle)
  const strictMap = new Map<TtTrack, Squad[]>();
  for (const t of TT_TRACKS) {
    const uniqChars = new Set((candsByTrack.get(t) ?? []).map((c) => c.charaId)).size;
    const targetSize = Math.min(3, uniqChars);
    let sqs = targetSize > 0 ? buildTrackSquads(t, [targetSize], !allowDupStyle) : buildTrackSquads(t, [0], false);
    if (sqs.length === 0 && !allowDupStyle && targetSize > 0) {
      sqs = buildTrackSquads(t, [targetSize], false);
    }
    if (sqs.length === 0) {
      sqs = buildTrackSquads(t, [2, 1, 0], false);
    }
    strictMap.set(t, sqs);
  }
  const fullTeams = searchTeams(strictMap);
  if (fullTeams.length > 0) return fullTeams;

  // Pass 2: Small rosters where cross-track character bottlenecks require fewer than 3 runners on a track
  const relaxedMap = new Map<TtTrack, Squad[]>();
  for (const t of TT_TRACKS) {
    relaxedMap.set(t, buildTrackSquads(t, [3, 2, 1, 0], false));
  }
  return searchTeams(relaxedMap);
}

type JobEntry = { track: TtTrack; veteranId: number; style: number };

type AptSet = {
  turf?: number;
  dirt?: number;
  short?: number;
  mile?: number;
  middle?: number;
  long?: number;
  nige?: number;
  senko?: number;
  sashi?: number;
  oikomi?: number;
};

function trackSurfaceApt(track: TtTrack, a?: AptSet): number {
  if (!a) return 0;
  return track === "dirt" ? (a.dirt ?? 0) : (a.turf ?? 0);
}

function trackDistApt(track: TtTrack, a?: AptSet): number {
  if (!a) return 0;
  switch (track) {
    case "sprint":
      return a.short ?? 0;
    case "medium":
      return a.middle ?? 0;
    case "long":
      return a.long ?? 0;
    case "mile":
    case "dirt":
      return a.mile ?? 0;
  }
}

function candStyleApt(style: number, a?: AptSet): number {
  if (!a) return 0;
  switch (style) {
    case 1:
      return a.nige ?? 0;
    case 2:
      return a.senko ?? 0;
    case 3:
      return a.sashi ?? 0;
    case 4:
      return a.oikomi ?? 0;
    default:
      return 0;
  }
}

/**
 * When a track has fewer than 6 distinct A/S characters (such as small rosters or shared Dirt/Sprint
 * bottlenecks), add top B-aptitude (and C-aptitude if <4) fallback jobs so the simulator can fill
 * all 15 slots instead of leaving a slot empty. Tracks with >=6 A/S characters are untouched.
 */
export function augmentFallbackR1Jobs(
  req: {
    veterans: Array<{ id: number; charaId: number; rankScore: number; aptitudes?: AptSet }>;
    excludeVeteranIds?: number[];
  },
  baseJobs: JobEntry[],
): { jobs: JobEntry[]; fallbackJobs: JobEntry[] } {
  const vetMap = new Map(req.veterans.map((v) => [v.id, v]));
  const exclude = new Set(req.excludeVeteranIds ?? []);
  const out = [...baseJobs];
  const fallbackJobs: JobEntry[] = [];

  for (const track of TT_TRACKS) {
    const existingKeys = new Set<string>();
    const coveredCharStyle = new Set<string>();
    const charas = new Set<number>();

    for (const j of out) {
      if (j.track !== track) continue;
      existingKeys.add(`${j.veteranId}:${j.style}`);
      const v = vetMap.get(j.veteranId);
      if (v) {
        charas.add(v.charaId);
        coveredCharStyle.add(`${v.charaId}:${j.style}`);
      }
    }

    const addPass = (minApt: number, targetCharCount: number, perCharStyleLimit: number) => {
      if (charas.size >= targetCharCount) return;
      for (const style of [1, 2, 3, 4]) {
        const byChara = new Map<number, typeof req.veterans>();
        for (const v of req.veterans) {
          if (exclude.has(v.id)) continue;
          if (coveredCharStyle.has(`${v.charaId}:${style}`)) continue;
          if (
            trackSurfaceApt(track, v.aptitudes) < minApt ||
            trackDistApt(track, v.aptitudes) < minApt ||
            candStyleApt(style, v.aptitudes) < minApt
          ) {
            continue;
          }
          const arr = byChara.get(v.charaId) ?? [];
          arr.push(v);
          byChara.set(v.charaId, arr);
        }
        for (const [cid, list] of byChara) {
          list.sort((a, b) => b.rankScore - a.rankScore);
          for (const v of list.slice(0, perCharStyleLimit)) {
            const key = `${v.id}:${style}`;
            if (!existingKeys.has(key)) {
              existingKeys.add(key);
              const job: JobEntry = { track, veteranId: v.id, style };
              out.push(job);
              fallbackJobs.push(job);
            }
          }
          charas.add(cid);
          coveredCharStyle.add(`${cid}:${style}`);
        }
      }
    };

    addPass(6, 6, 2);
    addPass(5, 4, 1);
  }

  return { jobs: out, fallbackJobs };
}

export async function runWasmOptimizeTeam(
  req: {
    veterans: any[];
    mode?: 'expected' | 'ceiling';
    supportBonusPct?: number;
    oppMargin?: number;
    allowDupStyle?: boolean;
    mood?: number;
    screenSeeds?: number;
    verifyMatches?: number;
    locks?: Array<{ track: string; veteranId: number; style?: string }>;
    excludeVeteranIds?: number[];
  },
  onProgress?: (p: SimProgress) => void,
): Promise<TeamSimResponse> {
  const workers = await getPool(onProgress);
  const fullReq = {
    mode: 'expected' as const,
    supportBonusPct: 0,
    oppMargin: 5000,
    allowDupStyle: true,
    mood: 4,
    screenSeeds: 20,
    verifyMatches: 50,
    locks: [],
    excludeVeteranIds: [],
    ...req,
  };
  const reqJson = JSON.stringify(fullReq);
  const vetsJson = JSON.stringify(fullReq.veterans);

  // Stage 1A: Balanced Pareto frontier (+ B/C fallback on bottlenecked tracks with <6 A/S characters)
  onProgress?.({ stage: 'round1', label: 'Round 1: Testing all eligible runners…', pct: 12 });
  const r1Plan = JSON.parse(await workers[0].call('plan_round1', { reqJson }));
  const augmented = augmentFallbackR1Jobs(fullReq, r1Plan.jobs);
  const r1Jobs = augmented.jobs;

  // Stage 1B: Round 1 (4 seeds) across all workers in parallel
  const r1Shards = shardJobs(r1Jobs, workers.length * 2);
  let r1Done = 0;
  const r1Scores: any[] = [];
  let r1Cursor = 0;

  await Promise.all(
    workers.map(async (w) => {
      while (r1Cursor < r1Shards.length) {
        const shard = r1Shards[r1Cursor++];
        const out = JSON.parse(
          await w.call('sim_candidate_batch', {
            veteransJson: vetsJson,
            jobsJson: JSON.stringify(shard),
            estUmaRating: r1Plan.estUmaRating,
            mood: fullReq.mood,
            seeds: 4,
            seedBase: 40000,
          }),
        );
        r1Scores.push(...out);
        r1Done += shard.length;
        const pct = 12 + Math.round((r1Done / Math.max(1, r1Jobs.length)) * 28);
        onProgress?.({ stage: 'round1', label: `Round 1: Tested ${r1Done}/${r1Jobs.length} runners`, pct });
      }
    }),
  );

  // Stage 1C: Select top 6 per (track, style) + locks (+ bottleneck fallback candidates)
  const protectedKeys = [...(r1Plan.lockedKeys ?? []), ...augmented.fallbackJobs];
  const r2Jobs = JSON.parse(
    await workers[0].call('plan_round2', {
      veteransJson: vetsJson,
      r1ScoresJson: JSON.stringify(r1Scores),
      lockedKeysJson: JSON.stringify(protectedKeys),
    }),
  );

  // Stage 1D: Round 2 (20 seeds) across all workers in parallel
  const r2Shards = shardJobs(r2Jobs, workers.length * 2);
  let r2Done = 0;
  const r2Scores: any[] = [];
  let r2Cursor = 0;

  await Promise.all(
    workers.map(async (w) => {
      while (r2Cursor < r2Shards.length) {
        const shard = r2Shards[r2Cursor++];
        const out = JSON.parse(
          await w.call('sim_candidate_batch', {
            veteransJson: vetsJson,
            jobsJson: JSON.stringify(shard),
            estUmaRating: r1Plan.estUmaRating,
            mood: fullReq.mood,
            seeds: fullReq.screenSeeds,
            seedBase: 50000,
          }),
        );
        r2Scores.push(...out);
        r2Done += shard.length;
        const pct = 40 + Math.round((r2Done / Math.max(1, r2Jobs.length)) * 35);
        onProgress?.({ stage: 'round2', label: `Round 2: Testing top ${r2Done}/${r2Jobs.length} contenders`, pct });
      }
    }),
  );

  // Stage 1E: Pick top 3 disjoint finalist lineups (handles shared bottlenecks & partial tracks cleanly)
  onProgress?.({ stage: 'verifying', label: 'Running final matches on top 3 teams…', pct: 78 });
  const finalists = solveFinalistsFromR2(fullReq, r2Scores);
  if (finalists.length === 0) {
    throw new Error('Could not form any valid Team Trials lineup from this roster and locks.');
  }

  // Stage 2: Verify all 3 finalists in parallel (with automatic post-verification [ACE] swap)
  let verifiedCount = 0;
  const verified = await Promise.all(
    finalists.map(async (f: any, idx: number) => {
      const w = workers[idx % workers.length];
      const scoreReq = {
        veterans: fullReq.veterans,
        slots: f.slots,
        matches: fullReq.verifyMatches,
        supportBonusPct: fullReq.supportBonusPct,
        oppMargin: fullReq.oppMargin,
        mood: fullReq.mood,
      };
      const res = JSON.parse(await w.call('verify_finalist', { reqJson: JSON.stringify(scoreReq) }));
      verifiedCount++;
      onProgress?.({
        stage: 'verifying',
        label: `Scored ${verifiedCount}/${finalists.length} finalist teams`,
        pct: 78 + Math.round((verifiedCount / Math.max(1, finalists.length)) * 20),
      });
      return res;
    }),
  );

  verified.sort((a, b) =>
    fullReq.mode === 'ceiling'
      ? (b.p90Score ?? 0) - (a.p90Score ?? 0)
      : (b.meanScore ?? 0) - (a.meanScore ?? 0),
  );
  onProgress?.({ stage: 'done', label: 'Optimization complete', pct: 100 });
  return verified[0];
}

export async function runWasmScoreTeam(req: {
  veterans: any[];
  slots: Record<string, Array<{ veteranId: number; style: string; isAce: boolean }>>;
  matches?: number;
  supportBonusPct?: number;
  oppMargin?: number;
  mood?: number;
}): Promise<TeamSimResponse> {
  const workers = await getPool();
  const fullReq = {
    matches: 50,
    supportBonusPct: 0,
    oppMargin: 5000,
    mood: 4,
    ...req,
  };
  return JSON.parse(await workers[0].call('score_team', { reqJson: JSON.stringify(fullReq) }));
}
