import { afterEach, describe, expect, it, vi } from "vitest";
import { generateCmCandidateComps, parseCustomOpponentJson, veteransToCustomOpponentTeam } from "./cmOptimizer";
import { parseCourseDist, partitionVeteransByCourse } from "../components/cmUiUtils";
import { computeStyleMix, mergeCmCompEvals, wilsonCI95, type CmCompEval, type CmPreset } from "./cmTypes";
import { buildRaceShards, fetchCmPresetIndex, runCmEvalLab, runCmTeamOptimizer } from "./cmWasmClient";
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

describe("cmOptimizer Phase 3 & 4 helpers", () => {
  afterEach(() => {
    resetWasmWorkerPool();
    vi.unstubAllGlobals();
  });

  it("generates unique-charaId comps with locked slots and supports", () => {
    const comps = generateCmCandidateComps(
      {
        aces: [
          { vetId: 1, charaId: 101, style: 2, role: "ace", soloWinRate: 0.4, soloTop3Rate: 0.7, soloHpRate: 1, score: 0.6, goldDebuffs: 0, whiteDebuffs: 0, hasRunaway: false, locked: true },
          { vetId: 2, charaId: 102, style: 3, role: "ace", soloWinRate: 0.35, soloTop3Rate: 0.6, soloHpRate: 1, score: 0.5, goldDebuffs: 0, whiteDebuffs: 0, hasRunaway: false, locked: false },
          { vetId: 3, charaId: 103, style: 4, role: "ace", soloWinRate: 0.3, soloTop3Rate: 0.5, soloHpRate: 1, score: 0.45, goldDebuffs: 0, whiteDebuffs: 0, hasRunaway: false, locked: false },
          { vetId: 4, charaId: 103, style: 2, role: "ace", soloWinRate: 0.25, soloTop3Rate: 0.5, soloHpRate: 1, score: 0.4, goldDebuffs: 0, whiteDebuffs: 0, hasRunaway: false, locked: false },
        ],
        supports: [
          { vetId: 5, charaId: 105, style: 3, role: "debuffer", soloWinRate: 0, soloTop3Rate: 0, soloHpRate: 1, score: 4, goldDebuffs: 1, whiteDebuffs: 2, hasRunaway: false, locked: false },
        ],
        screenedPairs: 5,
        totalVeterans: 5,
        filteredPoolSize: 50,
        lowSampleWarning: false,
      },
      [{ vetId: 1, style: 2 }],
      20,
    );
    expect(comps.length).toBeGreaterThanOrEqual(2);
    for (const c of comps) {
      expect(c.vetIds).toContain(1);
      // Duplicate charaId (vet 3 & vet 4 both 103) must never appear together
      expect(c.vetIds.includes(3) && c.vetIds.includes(4)).toBe(false);
    }
  });

  it("parses Hakuraku JSON and detects Runaway when converting roster veterans", () => {
    const parsed = parseCustomOpponentJson(
      JSON.stringify({
        id: "hak_1",
        members: [
          { card: 100201, chara: 1002, score: 26000, racingStyle: 5, stats: [1400, 900, 1100, 900, 1100], aptitudes: ["S", "A", "A"], skills: [[202051, 1]] },
          { card: 100601, chara: 1006, score: 25000, racingStyle: 2, stats: [1400, 1000, 1200, 1000, 1100], aptitudes: ["A", "S", "A"], skills: [[100061, 3]] },
          { card: 101101, chara: 1011, score: 17000, racingStyle: 3, role: "debuffer", stats: [900, 600, 700, 500, 1300], aptitudes: ["A", "A", "A"], skills: [[201151, 1]] },
        ],
      }),
    );
    expect(parsed).toHaveLength(1);
    expect(parsed[0].members[0].isRunaway).toBe(true);
    expect(parsed[0].members[0].style).toBe(1);
    expect(parsed[0].members[0].apt).toEqual([8, 7, 7]);

    const makeSpar = (id: number, skills: Array<{ id: number; level: number }>) => ({
      id,
      cardId: 100000 + id * 100 + 1,
      charaId: 1000 + id,
      rankScore: 24000,
      speed: 1300,
      stamina: 950,
      power: 1100,
      guts: 900,
      wit: 1100,
      aptitudes: { short: 1, mile: 7, middle: 8, long: 7, turf: 8, dirt: 1, nige: 7, senko: 7, sashi: 7, oikomi: 7 },
      skills,
    });
    const customTeam = veteransToCustomOpponentTeam(
      [makeSpar(1, [{ id: 202051, level: 1 }]), makeSpar(2, []), makeSpar(3, [])],
      [1, 2, 4],
      1,
      2000,
    );
    expect(customTeam.members[0].isRunaway).toBe(true);
    expect(customTeam.members[0].role).toBe("rabbit");
    expect(customTeam.members[1].isRunaway).toBe(false);
  });

  it.each([[2, 300], [8, 1000]])("runs multi-round Team Optimizer with %i workers", async (cores, races) => {
    class OptFakeWorker {
      onmessage: ((ev: { data: unknown }) => void) | null = null;
      onerror: ((ev: unknown) => void) | null = null;
      postMessage(msg: { id: number; type: string; payload: any }) {
        queueMicrotask(() => {
          if (msg.type === "init") {
            this.onmessage?.({ data: { id: msg.id, ok: true, result: "ok" } });
          } else if (msg.type === "cm_screen_candidates") {
            const { pairShard: [index, count] } = JSON.parse(msg.payload.optsJson);
            const ids = [1, 2, 3, 4].filter((_, i) => i % count === index);
            const screenRes = {
              aces: ids.map((id) => ({
                vetId: id,
                charaId: 1000 + id,
                style: 2,
                role: "ace",
                soloWinRate: 0.4 - id * 0.02,
                soloTop3Rate: 0.7,
                soloHpRate: 1,
                score: 0.5 - id * 0.02,
                goldDebuffs: 0,
                whiteDebuffs: 0,
                hasRunaway: false,
                locked: false,
              })),
              supports: [],
              screenedPairs: ids.length,
              totalVeterans: 4,
              filteredPoolSize: 100,
              lowSampleWarning: false,
            };
            this.onmessage?.({ data: { id: msg.id, ok: true, result: JSON.stringify(screenRes) } });
          } else if (msg.type === "cm_eval_comp_batch") {
            const comps = JSON.parse(msg.payload.compsJson) as Array<{ id: string; vetIds: [number, number, number]; styles: [number, number, number] }>;
            const opts = JSON.parse(msg.payload.optsJson) as { seeds: number };
            const out = comps.map((c) => ({
              id: c.id,
              vetIds: c.vetIds,
              styles: c.styles,
              races: opts.seeds,
              teamWins: Math.round(opts.seeds * (c.vetIds.includes(1) ? 0.4 : 0.25)),
              memberWins: [1, 1, 1],
              memberTop3: [2, 2, 2],
              memberHpSurvived: [opts.seeds, opts.seeds, opts.seeds],
              memberFullSpurt: [opts.seeds, opts.seeds, opts.seeds],
              memberUniqueProcs: [opts.seeds, opts.seeds, opts.seeds],
              winsByArchetype: { mixed: { races: opts.seeds, teamWins: Math.round(opts.seeds * 0.3) } },
              filteredPoolSize: 100,
              lowSampleWarning: false,
            }));
            this.onmessage?.({ data: { id: msg.id, ok: true, result: JSON.stringify(out) } });
          }
        });
      }
      terminate() {}
    }

    vi.stubGlobal("Worker", OptFakeWorker);
    vi.stubGlobal("window", { location: { href: "https://example.com/uma-legacy/" } });
    vi.stubGlobal("navigator", { hardwareConcurrency: cores, userAgent: "Mozilla/5.0", maxTouchPoints: 0 });
    vi.stubGlobal("fetch", async (url: string) => {
      if (url.endsWith("/cm/presets/index.json")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ currentCmId: 23, updatedAt: "2026-12-11T00:00:00Z", presets: [{ cmId: 23, cmKey: "cm23", name: "Pisces", courseLabel: "", conditionsLabel: "", snapshotAt: "", sampledTeams: 100, url: "/cm/presets/23.json" }] }),
        };
      }
      return {
        ok: true,
        status: 200,
        arrayBuffer: async () => new Uint8Array([0x1f, 0x8b, 0x08, 0x00]).buffer,
      };
    });

    const idx = await fetchCmPresetIndex("https://uma.draftedge.website");
    expect(idx.currentCmId).toBe(23);

    const preset: CmPreset = {
      schemaVersion: 1,
      meta: { cmId: 23, snapshotId: "cm23", name: "Pisces", courseId: 10504, ground: 1, weather: 1, season: 2, source: "hakuraku.moe", snapshotAt: "2026-12-11T00:00:00Z", sourceTeams: 100, sampledTeams: 100, debufferThreshold: 20000 },
      teams: [],
    };
    const makeVet = (id: number) => ({
      id, cardId: 100101, charaId: 1000 + id, name: `Uma ${id}`, title: "Test", talentLevel: 5, rarity: 5, rank: 1, rankScore: 22000,
      speed: 1400, stamina: 800, power: 1200, guts: 900, wit: 1100,
      aptitudes: { short: 1, mile: 7, middle: 8, long: 7, turf: 8, dirt: 1, nige: 7, senko: 7, sashi: 7, oikomi: 7 },
      skills: [], sparks: [], family: [], winSaddleCount: 0, createdAt: 0, createdText: "", whiteCount: 0, whiteParentCount: 0, whiteStars: 0, whiteParentStars: 0,
    }) as any;

    const result = await runCmTeamOptimizer({
      veterans: [makeVet(1), makeVet(2), makeVet(3), makeVet(4)],
      preset,
      tier: "graded_a",
      lobbyFilter: "all",
      parfait: true,
    });
    expect(result.topComps.length).toBeGreaterThan(0);
    expect(result.screen.screenedPairs).toBe(4);
    expect(result.screen.aces.map(a => a.vetId)).toEqual([1, 2, 3, 4]);
    expect(result.topComps[0].races).toBe(races);
    expect(result.topComps[0].vetIds).toContain(1);
  });
});

describe("cmUiUtils course grouping", () => {
  it("partitions course-eligible veterans separately from mismatched veterans", () => {
    expect(parseCourseDist("CM23 - Nakayama 2,000 m - Turf")).toBe(2000);
    expect(parseCourseDist("Dirt 1,600 m")).toBe(1600);
    const makeAptVet = (id: number, turf: number, middle: number) =>
      ({
        id,
        cardId: 100101,
        charaId: 1000 + id,
        name: `Uma ${id}`,
        title: "Test",
        rankScore: 20000,
        aptitudes: { short: 1, mile: 1, middle, long: 1, turf, dirt: 1, nige: 7, senko: 7, sashi: 7, oikomi: 7 },
      }) as any;
    const { eligible, other } = partitionVeteransByCourse(
      [makeAptVet(1, 7, 7), makeAptVet(2, 7, 2), makeAptVet(3, 3, 7)],
      1,
      2000,
    );
    expect(eligible.map((v) => v.id)).toEqual([1]);
    expect(other.map((v) => v.id)).toEqual([2, 3]);
  });

  it("retains front_helper in candidate comps when 6+ debuffers are present", () => {
    const comps = generateCmCandidateComps({
      aces: [1, 2, 3].map((id) => ({
        vetId: id,
        charaId: 100 + id,
        style: 2 as const,
        role: "ace" as const,
        soloWinRate: 0.35,
        soloTop3Rate: 0.6,
        soloHpRate: 1,
        score: 0.5,
        goldDebuffs: 0,
        whiteDebuffs: 0,
        hasRunaway: false,
        locked: false,
      })),
      supports: [
        ...[10, 11, 12, 13, 14, 15, 16].map((id) => ({
          vetId: id,
          charaId: 200 + id,
          style: 3 as const,
          role: "debuffer" as const,
          soloWinRate: 0,
          soloTop3Rate: 0,
          soloHpRate: 1,
          score: 5 - (id - 10) * 0.1,
          goldDebuffs: 1,
          whiteDebuffs: 2,
          hasRunaway: false,
          locked: false,
        })),
        {
          vetId: 99,
          charaId: 299,
          style: 1 as const,
          role: "front_helper" as const,
          soloWinRate: 0,
          soloTop3Rate: 0,
          soloHpRate: 1,
          score: 0.9,
          goldDebuffs: 0,
          whiteDebuffs: 0,
          hasRunaway: false,
          locked: false,
        },
      ],
      screenedPairs: 11,
      totalVeterans: 11,
      filteredPoolSize: 50,
      lowSampleWarning: false,
    });
    expect(comps.some((c) => c.vetIds.includes(99))).toBe(true);
  });
});
