import { afterEach, describe, expect, it, vi } from "vitest";
import { computeStyleMix, mergeCmCompEvals, wilsonCI95, type CmCompEval, type CmPreset } from "./cmTypes";
import { buildRaceShards, runCmEvalLab } from "./cmWasmClient";
import { resetWasmWorkerPool } from "./simWorkerPool";

describe("cmTypes helpers", () => {
  it("computes Wilson 95% CI cleanly", () => {
    expect(wilsonCI95(0, 0)).toEqual([0, 0]);
    const [lo, hi] = wilsonCI95(500, 1000);
    expect(lo).toBeGreaterThan(0.46);
    expect(lo).toBeLessThan(0.48);
    expect(hi).toBeGreaterThan(0.52);
    expect(hi).toBeLessThan(0.54);
  });

  it("throws on empty shard merge and merges shards cleanly", () => {
    expect(() => mergeCmCompEvals([])).toThrow("empty");
    const s1: CmCompEval = {
      id: "base",
      vetIds: [1, 2, 3],
      styles: [1, 2, 4],
      races: 500,
      teamWins: 200,
      memberWins: [100, 60, 40],
      memberTop3: [300, 220, 180],
      memberHpSurvived: [490, 480, 470],
      memberFullSpurt: [460, 450, 440],
      memberUniqueProcs: [410, 390, 350],
      winsByArchetype: { runaway: { races: 100, teamWins: 35 } },
      filteredPoolSize: 150,
      lowSampleWarning: false,
    };
    const s2: CmCompEval = {
      ...s1,
      teamWins: 210,
      memberWins: [110, 50, 50],
      winsByArchetype: { runaway: { races: 100, teamWins: 45 }, mixed: { races: 50, teamWins: 20 } },
    };
    const merged = mergeCmCompEvals([s1, s2]);
    expect(merged.races).toBe(1000);
    expect(merged.teamWins).toBe(410);
    expect(merged.memberWins).toEqual([210, 110, 90]);
    expect(merged.winsByArchetype.runaway).toEqual({ races: 200, teamWins: 80 });
    expect(merged.winsByArchetype.mixed).toEqual({ races: 50, teamWins: 20 });
  });

  it("computes style mix for tier bands", () => {
    const preset: CmPreset = {
      schemaVersion: 1,
      meta: {
        cmId: 23,
        snapshotId: "cm23",
        name: "Pisces Cup",
        courseId: 10504,
        ground: 1,
        weather: 1,
        season: 2,
        source: "hakuraku.moe",
        snapshotAt: "2026-12-11T00:00:00Z",
        sourceTeams: 100,
        sampledTeams: 1,
        debufferThreshold: 20000,
      },
      teams: [
        {
          id: "t0",
          band: "graded_b",
          archetype: "runaway",
          winRate: 0.25,
          members: [
            { cardId: 1, charaId: 1, score: 25000, role: "rabbit", style: 1, isRunaway: true, stats: [1200, 700, 1000, 800, 900], apt: [7, 7, 7], skills: [] },
            { cardId: 2, charaId: 2, score: 25000, role: "ace", style: 2, isRunaway: false, stats: [1200, 700, 1000, 800, 900], apt: [7, 7, 7], skills: [] },
            { cardId: 3, charaId: 3, score: 16000, role: "debuffer", style: 4, isRunaway: false, stats: [900, 600, 700, 400, 1200], apt: [7, 7, 2], skills: [] },
          ],
        },
      ],
    };
    expect(computeStyleMix(preset, "open")).toEqual({
      runaway: 1,
      front: 0,
      pace: 1,
      late: 0,
      end: 0,
      debuffer: 1,
      total: 3,
    });
  });
});

describe("buildRaceShards and runCmEvalLab", () => {
  afterEach(() => {
    resetWasmWorkerPool();
    vi.unstubAllGlobals();
  });

  it("splits races into contiguous non-overlapping CRN seed shards", () => {
    expect(buildRaceShards(1000, 4, 230_000)).toEqual([
      { seeds: 250, seedBase: 230_000 },
      { seeds: 250, seedBase: 230_250 },
      { seeds: 250, seedBase: 230_500 },
      { seeds: 250, seedBase: 230_750 },
    ]);
    expect(buildRaceShards(10, 4, 100)).toEqual([
      { seeds: 3, seedBase: 100 },
      { seeds: 3, seedBase: 103 },
      { seeds: 2, seedBase: 106 },
      { seeds: 2, seedBase: 108 },
    ]);
  });

  it("evaluates A/B comps across the shared worker pool and merges shards", async () => {
    class FakeWorker {
      onmessage: ((ev: any) => void) | null = null;
      onerror: ((ev: any) => void) | null = null;
      onmessageerror: (() => void) | null = null;

      postMessage(msg: { id: number; type: string; payload: any }) {
        queueMicrotask(() => {
          if (msg.type === "init") {
            this.onmessage?.({ data: { id: msg.id, ok: true, result: "{}" } });
          } else if (msg.type === "cm_eval_comp_batch") {
            const comps = JSON.parse(msg.payload.compsJson) as Array<{ id: string; vetIds: [number, number, number]; styles: [number, number, number] }>;
            const opts = JSON.parse(msg.payload.optsJson) as { seeds: number };
            const out: CmCompEval[] = comps.map((c, idx) => ({
              id: c.id,
              vetIds: c.vetIds,
              styles: c.styles,
              races: opts.seeds,
              teamWins: idx === 0 ? 10 : 15,
              memberWins: [idx === 0 ? 10 : 15, 0, 0],
              memberTop3: [20, 10, 5],
              memberHpSurvived: [opts.seeds, opts.seeds, opts.seeds],
              memberFullSpurt: [opts.seeds, opts.seeds, opts.seeds],
              memberUniqueProcs: [25, 20, 15],
              winsByArchetype: { mixed: { races: opts.seeds, teamWins: idx === 0 ? 10 : 15 } },
              filteredPoolSize: 150,
              lowSampleWarning: false,
            }));
            this.onmessage?.({ data: { id: msg.id, ok: true, result: JSON.stringify(out) } });
          }
        });
      }
      terminate() {}
    }

    vi.stubGlobal("Worker", FakeWorker);
    vi.stubGlobal("window", { location: { href: "https://example.com/uma-legacy/" } });
    vi.stubGlobal("navigator", { hardwareConcurrency: 2, userAgent: "Mozilla/5.0", maxTouchPoints: 0 });
    vi.stubGlobal("fetch", async () => ({
      ok: true,
      status: 200,
      arrayBuffer: async () => new Uint8Array([0x1f, 0x8b, 0x08, 0x00]).buffer,
    }));

    const preset: CmPreset = {
      schemaVersion: 1,
      meta: {
        cmId: 23,
        snapshotId: "cm23",
        name: "Pisces Cup",
        courseId: 10504,
        ground: 1,
        weather: 1,
        season: 2,
        source: "hakuraku.moe",
        snapshotAt: "2026-12-11T00:00:00Z",
        sourceTeams: 100,
        sampledTeams: 1,
        debufferThreshold: 20000,
      },
      teams: [],
    };
    const makeVet = (id: number) =>
      ({
        id,
        cardId: 100101,
        charaId: 1000 + id,
        name: `Uma ${id}`,
        title: "Test",
        talentLevel: 5,
        rarity: 5,
        rank: 1,
        rankScore: 22000,
        speed: 1400,
        stamina: 800,
        power: 1200,
        guts: 900,
        wit: 1100,
        aptitudes: { short: 1, mile: 7, middle: 8, long: 7, turf: 8, dirt: 1, nige: 7, senko: 7, sashi: 7, oikomi: 7 },
        skills: [],
        sparks: [],
        family: [],
        winSaddleCount: 0,
        createdAt: 0,
        createdText: "",
        whiteCount: 0,
        whiteParentCount: 0,
        whiteStars: 0,
        whiteParentStars: 0,
      }) as any;

    const res = await runCmEvalLab({
      veterans: [makeVet(1), makeVet(2), makeVet(3), makeVet(4)],
      comps: [
        { id: "base", vetIds: [1, 2, 3], styles: [1, 2, 4] },
        { id: "swap", vetIds: [4, 2, 3], styles: [1, 2, 4] },
      ],
      preset,
      tier: "graded_a",
      lobbyFilter: "all",
      parfait: true,
      races: 100,
    });
    expect(res).toHaveLength(2);
    expect(res[0].races).toBe(100);
    expect(res[0].teamWins).toBe(20);
    expect(res[1].teamWins).toBe(30);
  });
});
