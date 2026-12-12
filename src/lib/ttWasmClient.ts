import { fingerprint, runBatch, type RunSession } from "./optimizerSession";
import { optimizerBudget } from "./optimizerBudget";
import {
  getSimWorkerPool,
  computeWorkerCount,
  resetWasmWorkerPool,
  type WorkerEnvInfo,
} from "./simWorkerPool";
import { TT_TRACKS, type TtStyle, type TtTrack } from "./teamTrials";
import type { TeamSimResponse } from "./ttSim";

export { computeWorkerCount, resetWasmWorkerPool, type WorkerEnvInfo };

export interface SimProgress {
  stage: 'loading' | 'round1' | 'round2' | 'verifying' | 'done';
  label: string;
  pct: number;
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
  session?: RunSession,
): Promise<TeamSimResponse> {
  const workers = await getSimWorkerPool(() =>
    onProgress?.({ stage: 'loading', label: 'Loading race data (~3.8 MB, first run only)…', pct: 5 }),
  );
  const initial = session?.remember("initial", optimizerBudget(workers.length)) ?? optimizerBudget(workers.length);
  const fullReq = {
    mode: 'expected' as const,
    supportBonusPct: 0,
    oppMargin: 5000,
    allowDupStyle: true,
    mood: 4,
    screenSeeds: initial.ttSecond,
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
  // The planner may enumerate hash maps in a different order after a reload.
  const r1Jobs = augmented.jobs.sort((a, b) =>
    a.veteranId - b.veteranId || a.style - b.style || a.track.localeCompare(b.track));

  const started = performance.now();
  const r1Shards = shardJobs(r1Jobs, workers.length * 2);
  let r1Done = 0;
  const r1Scores: any[] = [];
  let r1Cursor = 0;

  await Promise.all(
    workers.map(async (w) => {
      while (r1Cursor < r1Shards.length) {
        const shard = r1Shards[r1Cursor++];
        const out = JSON.parse(
          await runBatch(session, `r1-${fingerprint(shard)}`, () => w.call('sim_candidate_batch', {
            veteransJson: vetsJson,
            jobsJson: JSON.stringify(shard),
            estUmaRating: r1Plan.estUmaRating,
            mood: fullReq.mood,
            seeds: initial.ttFirst,
            seedBase: 40000,
          })),
        );
        r1Scores.push(...out);
        r1Done += shard.length;
        const pct = 12 + Math.round((r1Done / Math.max(1, r1Jobs.length)) * 28);
        onProgress?.({ stage: 'round1', label: `Round 1: Tested ${r1Done}/${r1Jobs.length} runners`, pct });
      }
    }),
  );

  const measured = optimizerBudget(workers.length, {
    races: r1Done * initial.ttFirst,
    elapsedMs: performance.now() - started,
  });
  const budget = session?.remember("budget", measured) ?? measured;
  const secondSeeds = req.screenSeeds ?? budget.ttSecond;

  // Stable order keeps tied candidates and downstream batches identical on resume.
  r1Scores.sort((a, b) => a.veteranId - b.veteranId);
  // Stage 1C: Select top 6 per (track, style) + locks (+ bottleneck fallback candidates)
  const protectedKeys = [...(r1Plan.lockedKeys ?? []), ...augmented.fallbackJobs];
  const r2Jobs = JSON.parse(
    await workers[0].call('plan_round2', {
      veteransJson: vetsJson,
      r1ScoresJson: JSON.stringify(r1Scores),
      lockedKeysJson: JSON.stringify(protectedKeys),
    }),
  );

  const r2Shards = shardJobs(r2Jobs, workers.length * 2);
  let r2Done = 0;
  const r2Scores: any[] = [];
  let r2Cursor = 0;

  await Promise.all(
    workers.map(async (w) => {
      while (r2Cursor < r2Shards.length) {
        const shard = r2Shards[r2Cursor++];
        const out = JSON.parse(
          await runBatch(session, `r2-${fingerprint(shard)}`, () => w.call('sim_candidate_batch', {
            veteransJson: vetsJson,
            jobsJson: JSON.stringify(shard),
            estUmaRating: r1Plan.estUmaRating,
            mood: fullReq.mood,
            seeds: secondSeeds,
            seedBase: 50000,
          })),
        );
        r2Scores.push(...out);
        r2Done += shard.length;
        const pct = 40 + Math.round((r2Done / Math.max(1, r2Jobs.length)) * 35);
        onProgress?.({ stage: 'round2', label: `Round 2: Testing top ${r2Done}/${r2Jobs.length} contenders · ${secondSeeds} races each`, pct });
      }
    }),
  );

  // Use the same bounded search as native optimization, off the UI thread.
  onProgress?.({ stage: 'verifying', label: 'Selecting finalist lineups…', pct: 78 });
  const candidates: SolvedFinalist[] = JSON.parse(await workers[0].call('pick_finalists', {
    reqJson,
    r2ScoresJson: JSON.stringify(r2Scores),
  }));
  const finalists = candidates.slice(0, budget.ttTeams);
  if (finalists.length === 0) {
    throw new Error('Could not form any valid Team Trials lineup from this roster and locks.');
  }

  onProgress?.({ stage: 'verifying', label: `Running final matches on ${finalists.length} teams…`, pct: 78 });
  let verifiedCount = 0;
  // Faster cores take the next available finalist. Keep input order for ties.
  const verified = new Array<TeamSimResponse>(finalists.length);
  let nextFinalist = 0;
  await Promise.all(workers.map(async w => {
    while (nextFinalist < finalists.length) {
      const idx = nextFinalist++;
      const f = finalists[idx];
      const scoreReq = {
        veterans: fullReq.veterans,
        slots: f.slots,
        matches: fullReq.verifyMatches,
        supportBonusPct: fullReq.supportBonusPct,
        oppMargin: fullReq.oppMargin,
        mood: fullReq.mood,
      };
      const res = JSON.parse(await runBatch(session, `verify-${fingerprint(f.slots)}`, () =>
        w.call('verify_finalist', { reqJson: JSON.stringify(scoreReq) })));
      verifiedCount++;
      onProgress?.({
        stage: 'verifying',
        label: `Scored ${verifiedCount}/${finalists.length} finalist teams`,
        pct: 78 + Math.round((verifiedCount / Math.max(1, finalists.length)) * 20),
      });
      verified[idx] = res;
    }
  }));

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
  const workers = await getSimWorkerPool();
  const fullReq = {
    matches: 50,
    supportBonusPct: 0,
    oppMargin: 5000,
    mood: 4,
    ...req,
  };
  return JSON.parse(await workers[0].call('score_team', { reqJson: JSON.stringify(fullReq) }));
}
