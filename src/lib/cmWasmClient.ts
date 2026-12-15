import { fingerprint, runBatch, type RunSession } from "./optimizerSession";
import type { Veteran } from "../types";
import { runCmOptimize, type CmRunnerBackend, type VeteranLike } from "./cmOptimizer";
import {
  CM_VALIDATION_SEED,
  mergeCmCompEvals,
  type CmComp,
  type CmCompEval,
  type CmEvalOptions,
  type CmLobbyFilter,
  type CmLockedSlot,
  type CmOptimizeProgress,
  type CmOptimizeResult,
  type CmPreset,
  type CmPresetIndex,
  type CmPresetTeam,
  type CmScreenOptions,
  type CmScreenResult,
  type CmTier,
} from "./cmTypes";
import { getSimWorkerPool, type WorkerHandle } from "./simWorkerPool";
import { compactVeteransForSim } from "./ttSim";

export const DEFAULT_CM_API_ORIGIN = "https://uma.draftedge.website";

export interface CmProgress {
  doneRaces: number;
  totalRaces: number;
  label: string;
  pct: number;
}

export async function fetchCmPreset(
  cmId: "current" | number = "current",
  apiOrigin = DEFAULT_CM_API_ORIGIN,
  explicitUrl?: string,
): Promise<CmPreset> {
  const base = apiOrigin.replace(/\/+$/, "");
  const path = explicitUrl
    ? explicitUrl.startsWith("http")
      ? explicitUrl
      : `${base}${explicitUrl.startsWith("/") ? "" : "/"}${explicitUrl}`
    : `${base}${cmId === "current" ? "/cm/presets/current" : `/cm/presets/${cmId}.json`}`;
  const resp = await fetch(path);
  if (!resp.ok) {
    throw new Error(`Failed to fetch CM preset (${resp.status})`);
  }
  const parsed = (await resp.json()) as CmPreset;
  if (!parsed || !parsed.meta || !Array.isArray(parsed.teams) || parsed.teams.length === 0) {
    throw new Error("Invalid CM preset payload");
  }
  return parsed;
}

export async function fetchCmPresetIndex(
  apiOrigin = DEFAULT_CM_API_ORIGIN,
): Promise<CmPresetIndex> {
  const base = apiOrigin.replace(/\/+$/, "");
  try {
    const resp = await fetch(`${base}/cm/presets/index.json`);
    if (resp.ok) {
      const parsed = (await resp.json()) as CmPresetIndex;
      if (parsed && Array.isArray(parsed.presets) && parsed.presets.length > 0) {
        return parsed;
      }
    }
  } catch {
    // Fall back to /cm/presets/current when /index.json is unavailable
  }

  const current = await fetchCmPreset("current", apiOrigin);
  return {
    currentCmId: current.meta.cmId,
    updatedAt: current.meta.snapshotAt,
    presets: [
      {
        cmId: current.meta.cmId,
        cmKey: current.meta.cmKey ?? `cm${current.meta.cmId}`,
        name: current.meta.name,
        courseLabel: current.meta.courseLabel ?? "",
        conditionsLabel: current.meta.conditionsLabel ?? "",
        snapshotAt: current.meta.snapshotAt,
        sampledTeams: current.meta.sampledTeams,
        url: "/cm/presets/current",
      },
    ],
  };
}

export function buildRaceShards(
  totalRaces: number,
  workerCount: number,
  seedBase: number,
): Array<{ seeds: number; seedBase: number }> {
  const clampedRaces = Math.max(1, Math.floor(totalRaces));
  const shardCount = Math.max(1, Math.min(workerCount, clampedRaces));
  const baseCount = Math.floor(clampedRaces / shardCount);
  const rem = clampedRaces % shardCount;
  const shards: Array<{ seeds: number; seedBase: number }> = [];
  let cursor = seedBase;
  for (let i = 0; i < shardCount; i++) {
    const seeds = baseCount + (i < rem ? 1 : 0);
    shards.push({ seeds, seedBase: cursor });
    cursor += seeds;
  }
  return shards;
}

function throwIfAborted(signal?: AbortSignal) {
  if (signal?.aborted) {
    throw new DOMException("CM simulation cancelled", "AbortError");
  }
}

async function runPoolQueue<T>(
  workers: WorkerHandle[],
  tasks: Array<(w: WorkerHandle) => Promise<T>>,
  signal?: AbortSignal,
): Promise<T[]> {
  const results = new Array<T>(tasks.length);
  let cursor = 0;
  const concurrency = Math.max(1, Math.min(workers.length, tasks.length));

  await Promise.all(
    Array.from({ length: concurrency }, async (_, workerIdx) => {
      const worker = workers[workerIdx];
      while (true) {
        throwIfAborted(signal);
        const taskIdx = cursor++;
        if (taskIdx >= tasks.length) break;
        results[taskIdx] = await tasks[taskIdx](worker);
      }
    }),
  );

  return results;
}

export async function runCmEvalLab(
  req: {
    veterans: Veteran[];
    comps: CmComp[];
    preset: CmPreset;
    tier: CmTier;
    lobbyFilter: CmLobbyFilter;
    parfait: boolean;
    races: number;
    seedBase?: number;
    customOpponents?: CmPresetTeam[];
  },
  onProgress?: (p: CmProgress) => void,
  signal?: AbortSignal,
): Promise<CmCompEval[]> {
  if (req.comps.length === 0) {
    throw new Error("At least one composition is required");
  }
  throwIfAborted(signal);
  const totalRaces = Math.max(10, Math.min(5000, Math.round(req.races)));
  const seedBase = req.seedBase ?? CM_VALIDATION_SEED;

  const workers = await getSimWorkerPool(() => {
    onProgress?.({
      doneRaces: 0,
      totalRaces,
      label: "Loading race data (~3.8 MB, first run only)...",
      pct: 5,
    });
  });
  throwIfAborted(signal);

  const usedIds = new Set<number>();
  for (const comp of req.comps) {
    for (const id of comp.vetIds) usedIds.add(id);
  }
  const relevantVets = compactVeteransForSim(req.veterans.filter((v) => usedIds.has(v.id)));
  const veteransJson = JSON.stringify(relevantVets);
  const compsJson = JSON.stringify(req.comps);
  const presetJson = JSON.stringify(req.preset);

  const shards = buildRaceShards(totalRaces, workers.length, seedBase);
  onProgress?.({
    doneRaces: 0,
    totalRaces,
    label: `Running ${totalRaces.toLocaleString()} CM races across ${shards.length} workers...`,
    pct: 12,
  });

  let completedRaces = 0;
  const perShardResults = await runPoolQueue(
    workers,
    shards.map((shard) => async (worker) => {
      const opts: CmEvalOptions = {
        tier: req.tier,
        lobbyFilter: req.lobbyFilter,
        parfait: req.parfait,
        seeds: shard.seeds,
        seedBase: shard.seedBase,
        ...(req.customOpponents && req.customOpponents.length > 0
          ? { customOpponents: req.customOpponents }
          : {}),
      };
      const raw = await worker.call("cm_eval_comp_batch", {
        veteransJson,
        compsJson,
        presetJson,
        optsJson: JSON.stringify(opts),
      });
      const parsed = JSON.parse(raw) as CmCompEval[];
      completedRaces += shard.seeds;
      const pct = 12 + Math.round((completedRaces / totalRaces) * 86);
      onProgress?.({
        doneRaces: completedRaces,
        totalRaces,
        label: `Simulated ${completedRaces.toLocaleString()}/${totalRaces.toLocaleString()} races`,
        pct,
      });
      return parsed;
    }),
    signal,
  );

  const merged = req.comps.map((_, compIdx) =>
    mergeCmCompEvals(perShardResults.map((shardRes) => shardRes[compIdx])),
  );
  onProgress?.({ doneRaces: totalRaces, totalRaces, label: "Simulation complete", pct: 100 });
  return merged;
}

// Each worker prunes the full roster identically, then evaluates disjoint
// veteran/style pairs. A veteran's best style may be on any worker.
export function mergeScreenResults(parts: CmScreenResult[], limit: number): CmScreenResult {
  const ranked = parts.flatMap(p => p.aces).sort((a, b) =>
    Number(b.locked) - Number(a.locked) || b.score - a.score ||
    b.soloHpRate - a.soloHpRate || a.vetId - b.vetId || a.style - b.style);
  const seen = new Set<number>();
  const aces = ranked.filter(c => {
    if (seen.has(c.vetId) || (!c.locked && seen.size >= limit)) return false;
    seen.add(c.vetId);
    return true;
  });
  return { ...parts[0], aces, screenedPairs: parts.reduce((n, p) => n + p.screenedPairs, 0) };
}

export async function runCmTeamOptimizer(
  req: {
    veterans: Veteran[];
    preset: CmPreset;
    tier: CmTier;
    lobbyFilter: CmLobbyFilter;
    parfait: boolean;
    locked?: CmLockedSlot[];
    customOpponents?: CmPresetTeam[];
  },
  onProgress?: (p: CmOptimizeProgress) => void,
  signal?: AbortSignal,
  session?: RunSession,
): Promise<CmOptimizeResult> {
  throwIfAborted(signal);
  const workers = await getSimWorkerPool(() => {
    onProgress?.({
      stage: "screening",
      label: "Loading race data (~3.8 MB, first run only)...",
      completedUnits: 0,
      totalUnits: 1,
      candidateCount: req.veterans.length,
    });
  });
  throwIfAborted(signal);

  const compactVets = compactVeteransForSim(req.veterans) as unknown as VeteranLike[];
  let activeRoundProgress: CmOptimizeProgress | null = null;

  const backend: CmRunnerBackend = {
    async screenCandidates(
      veterans: VeteranLike[],
      preset: CmPreset,
      opts: CmScreenOptions,
      locked: CmLockedSlot[],
    ): Promise<CmScreenResult> {
      throwIfAborted(signal);
      const shared = {
        veteransJson: JSON.stringify(veterans),
        presetJson: JSON.stringify(preset),
        lockedJson: JSON.stringify(locked),
      };
      const count = opts.pairShard ? 1 : Math.min(workers.length, Math.max(1, veterans.length));
      const parts = await runPoolQueue(workers, Array.from({ length: count }, (_, index) =>
        async (worker: WorkerHandle) => {
          const optsJson = JSON.stringify({ ...opts, pairShard: opts.pairShard ?? [index, count] });
          const raw = await runBatch(session, opts.pairShard ? "support-scan" : `screen-${count}-${index}`, () =>
            worker.call("cm_screen_candidates", { ...shared, optsJson }));
          return JSON.parse(raw) as CmScreenResult;
        }), signal);
      return mergeScreenResults(parts, opts.maxAces ?? 72);
    },

    async evalComps(
      veterans: VeteranLike[],
      comps: CmComp[],
      preset: CmPreset,
      opts: CmEvalOptions,
    ): Promise<CmCompEval[]> {
      if (comps.length === 0) return [];
      throwIfAborted(signal);

      const usedIds = new Set<number>();
      for (const comp of comps) {
        for (const id of comp.vetIds) usedIds.add(id);
      }
      const relevantVets = veterans.filter((v) => usedIds.has(v.id));
      const veteransJson = JSON.stringify(relevantVets);
      const presetJson = JSON.stringify(preset);

      // Shard across comps when there are plenty of candidates; split across races in finalists rounds.
      const raceShardCount =
        comps.length >= workers.length * 2
          ? (workers.length === 2 && opts.seeds >= 300 && comps.length % 2 ? 2 : 1)
          : Math.max(1, Math.min(opts.seeds, Math.ceil((workers.length * 2) / comps.length)));
      const compChunkSize =
        raceShardCount > 1
          ? 1
          : Math.max(1, Math.min(6, Math.ceil(comps.length / Math.max(1, workers.length * 2))));

      const compChunks: CmComp[][] = [];
      for (let i = 0; i < comps.length; i += compChunkSize) {
        compChunks.push(comps.slice(i, i + compChunkSize));
      }
      const raceShards = buildRaceShards(opts.seeds, raceShardCount, opts.seedBase);
      const totalTasks = compChunks.length * raceShards.length;
      let doneTasks = 0;

      const taskFns: Array<(w: WorkerHandle) => Promise<CmCompEval[]>> = [];
      for (const chunk of compChunks) {
        const compsJson = JSON.stringify(chunk);
        for (const shard of raceShards) {
          taskFns.push(async (worker) => {
            const shardOpts: CmEvalOptions = {
              ...opts,
              seeds: shard.seeds,
              seedBase: shard.seedBase,
            };
            const key = `eval-${shard.seedBase}-${shard.seeds}-${fingerprint(compsJson)}`;
            const raw = await runBatch(session, key, () => worker.call("cm_eval_comp_batch", {
              veteransJson,
              compsJson,
              presetJson,
              optsJson: JSON.stringify(shardOpts),
            }));
            doneTasks++;
            if (activeRoundProgress) {
              const approxUnits = Math.round((doneTasks / totalTasks) * (activeRoundProgress.batchUnits ?? activeRoundProgress.totalUnits));
              onProgress?.({
                ...activeRoundProgress,
                completedUnits: Math.min(activeRoundProgress.totalUnits, activeRoundProgress.completedUnits + approxUnits),
              });
            }
            return JSON.parse(raw) as CmCompEval[];
          });
        }
      }

      const taskResults = await runPoolQueue(workers, taskFns, signal);

      // Reassemble shards by comp id while preserving input comp order.
      const evalsByCompId = new Map<string, CmCompEval[]>();
      for (const batch of taskResults) {
        for (const ev of batch) {
          let arr = evalsByCompId.get(ev.id);
          if (!arr) {
            arr = [];
            evalsByCompId.set(ev.id, arr);
          }
          arr.push(ev);
        }
      }
      return comps.map((c) => mergeCmCompEvals(evalsByCompId.get(c.id) ?? []));
    },
  };

  return runCmOptimize(
    backend,
    compactVets,
    req.preset,
    {
      tier: req.tier,
      lobbyFilter: req.lobbyFilter,
      parfait: req.parfait,
      ...(req.customOpponents && req.customOpponents.length > 0
        ? { customOpponents: req.customOpponents }
        : {}),
    },
    req.locked ?? [],
    (p) => {
      activeRoundProgress = p;
      onProgress?.(p);
    },
    signal,
    workers.length,
    session,
  );
}
