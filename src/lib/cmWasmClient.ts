import type { Veteran } from "../types";
import {
  mergeCmCompEvals,
  type CmComp,
  type CmCompEval,
  type CmEvalOptions,
  type CmLobbyFilter,
  type CmPreset,
  type CmTier,
} from "./cmTypes";
import { getSimWorkerPool } from "./simWorkerPool";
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
): Promise<CmPreset> {
  const base = apiOrigin.replace(/\/+$/, "");
  const path = cmId === "current" ? "/cm/presets/current" : `/cm/presets/${cmId}`;
  const resp = await fetch(`${base}${path}`);
  if (!resp.ok) {
    throw new Error(`Failed to fetch CM preset (${resp.status})`);
  }
  const parsed = (await resp.json()) as CmPreset;
  if (!parsed || !parsed.meta || !Array.isArray(parsed.teams) || parsed.teams.length === 0) {
    throw new Error("Invalid CM preset payload");
  }
  return parsed;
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
  },
  onProgress?: (p: CmProgress) => void,
): Promise<CmCompEval[]> {
  if (req.comps.length === 0) {
    throw new Error("At least one composition is required");
  }
  const totalRaces = Math.max(10, Math.min(5000, Math.round(req.races)));
  const seedBase = req.seedBase ?? 230_000;

  const workers = await getSimWorkerPool(() => {
    onProgress?.({
      doneRaces: 0,
      totalRaces,
      label: "Loading race data (~3.8 MB, first run only)…",
      pct: 5,
    });
  });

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
    label: `Running ${totalRaces.toLocaleString()} CM races across ${shards.length} workers…`,
    pct: 12,
  });

  let completedRaces = 0;
  const perShardResults = await Promise.all(
    shards.map(async (shard, idx) => {
      const opts: CmEvalOptions = {
        tier: req.tier,
        lobbyFilter: req.lobbyFilter,
        parfait: req.parfait,
        seeds: shard.seeds,
        seedBase: shard.seedBase,
      };
      const raw = await workers[idx % workers.length].call("cm_eval_comp_batch", {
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
  );

  const merged = req.comps.map((_, compIdx) =>
    mergeCmCompEvals(perShardResults.map((shardRes) => shardRes[compIdx])),
  );
  onProgress?.({ doneRaces: totalRaces, totalRaces, label: "Simulation complete", pct: 100 });
  return merged;
}
