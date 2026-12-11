import { afterEach, describe, expect, it, vi } from "vitest";
import {
  augmentFallbackR1Jobs,
  computeWorkerCount,
  resetWasmWorkerPool,
  runWasmScoreTeam,
  solveFinalistsFromR2,
  type CandidateScoreItem,
} from "./ttWasmClient";

describe("solveFinalistsFromR2", () => {
  it("solves shared-character bottlenecks across tracks even when top-24 combos collide", () => {
    const veterans: Array<{ id: number; charaId: number; rankScore: number }> = [];
    const r2Scores: CandidateScoreItem[] = [];
    let nextId = 1;

    const addCand = (
      track: CandidateScoreItem["track"],
      charaId: number,
      style: number,
      avgPts: number,
      rankScore = 18000,
    ) => {
      const id = nextId++;
      veterans.push({ id, charaId, rankScore });
      r2Scores.push({ track, veteranId: id, style, avgPts });
      return id;
    };

    // Dirt only has 3 distinct characters and requires charaId 1010.
    addCand("dirt", 1052, 1, 15000);
    addCand("dirt", 1046, 2, 16000);
    addCand("dirt", 1010, 3, 17000);

    // Sprint has 4 characters (1041, 1004, 1010, 1061).
    // Without chara-triplet deduplication, 3 styles each of (1041, 1004, 1010) produce 27
    // high-scoring squads that crowd out (1041, 1004, 1061) from a naive top-24 slice.
    for (const style of [1, 2, 3]) {
      addCand("sprint", 1041, style, 22000 - style * 10);
      addCand("sprint", 1004, style, 21500 - style * 10);
      addCand("sprint", 1010, style, 21000 - style * 10);
    }
    addCand("sprint", 1061, 4, 14000);

    // Full disjoint trios for mile, medium, long.
    addCand("mile", 2001, 1, 18000);
    addCand("mile", 2002, 2, 17900);
    addCand("mile", 2003, 3, 17800);

    addCand("medium", 3001, 1, 18000);
    addCand("medium", 3002, 2, 17900);
    addCand("medium", 3003, 3, 17800);

    addCand("long", 4001, 1, 18000);
    addCand("long", 4002, 2, 17900);
    addCand("long", 4003, 3, 17800);

    const solved = solveFinalistsFromR2({ veterans, allowDupStyle: false }, r2Scores);
    expect(solved.length).toBeGreaterThan(0);

    const top = solved[0];
    const vetToChara = new Map(veterans.map((v) => [v.id, v.charaId]));
    const allSlots = [
      ...top.slots.sprint,
      ...top.slots.mile,
      ...top.slots.medium,
      ...top.slots.long,
      ...top.slots.dirt,
    ];
    expect(allSlots).toHaveLength(15);

    const usedCharas = allSlots.map((s) => vetToChara.get(s.veteranId));
    expect(new Set(usedCharas).size).toBe(15);

    const sprintCharas = new Set(top.slots.sprint.map((s) => vetToChara.get(s.veteranId)));
    const dirtCharas = new Set(top.slots.dirt.map((s) => vetToChara.get(s.veteranId)));
    expect(dirtCharas).toEqual(new Set([1052, 1046, 1010]));
    expect(sprintCharas).toEqual(new Set([1041, 1004, 1061]));
  });

  it("falls back cleanly for partial (<3 runner) tracks and style-constrained rosters", () => {
    const veterans = [
      { id: 1, charaId: 101, rankScore: 15000 },
      { id: 2, charaId: 102, rankScore: 15000 },
      { id: 3, charaId: 103, rankScore: 15000 },
      { id: 4, charaId: 104, rankScore: 15000 },
    ];
    const r2Scores: CandidateScoreItem[] = [
      // Sprint has 3 chars all sharing style 1 (impossible under strict !allowDupStyle)
      { track: "sprint", veteranId: 1, style: 1, avgPts: 15000 },
      { track: "sprint", veteranId: 2, style: 1, avgPts: 14900 },
      { track: "sprint", veteranId: 3, style: 1, avgPts: 14800 },
      // Dirt only has 1 character, plus overlaps with sprint charaId 101 on another style
      { track: "dirt", veteranId: 4, style: 2, avgPts: 14000 },
      { track: "dirt", veteranId: 1, style: 2, avgPts: 13000 },
    ];

    const solved = solveFinalistsFromR2({ veterans, allowDupStyle: false }, r2Scores);
    expect(solved.length).toBeGreaterThan(0);
    expect(solved[0].slots.sprint).toHaveLength(3);
    expect(solved[0].slots.dirt).toHaveLength(1);
    expect(solved[0].slots.mile).toHaveLength(0);
  });

  it("preserves locked candidates even when ranked below top 24 on a track", () => {
    const veterans: Array<{ id: number; charaId: number; rankScore: number }> = [];
    const r2Scores: CandidateScoreItem[] = [];
    let nextId = 1;

    const addCand = (
      track: CandidateScoreItem["track"],
      charaId: number,
      style: number,
      avgPts: number,
    ) => {
      const id = nextId++;
      veterans.push({ id, charaId, rankScore: 18000 });
      r2Scores.push({ track, veteranId: id, style, avgPts });
      return id;
    };

    // 26 distinct Sprint candidates so the last one ranks #26
    for (let i = 0; i < 25; i++) {
      addCand("sprint", 1100 + i, (i % 4) + 1, 22000 - i * 50);
    }
    const lockedId = addCand("sprint", 1999, 2, 10000);

    for (const [idx, tr] of (["mile", "medium", "long", "dirt"] as const).entries()) {
      const base = (idx + 2) * 1000;
      addCand(tr, base + 1, 1, 18000);
      addCand(tr, base + 2, 2, 17900);
      addCand(tr, base + 3, 3, 17800);
    }

    const solved = solveFinalistsFromR2(
      {
        veterans,
        allowDupStyle: true,
        locks: [{ track: "sprint", veteranId: lockedId, style: "pace" }],
      },
      r2Scores,
    );
    expect(solved.length).toBeGreaterThan(0);
    expect(solved[0].slots.sprint.some((s) => s.veteranId === lockedId && s.style === "pace")).toBe(true);
  });
});

describe("augmentFallbackR1Jobs", () => {
  it("adds B-aptitude candidates only on bottlenecked tracks (<6 A/S chars) and ignores tracks with >=6 chars", () => {
    const makeApt = (over: Partial<Record<string, number>> = {}) => ({
      turf: 7,
      dirt: 1,
      short: 1,
      mile: 7,
      middle: 7,
      long: 7,
      nige: 7,
      senko: 7,
      sashi: 7,
      oikomi: 7,
      ...over,
    });
    const veterans = [
      // 3 A/S Sprint chars
      { id: 1, charaId: 1041, rankScore: 18000, aptitudes: makeApt({ short: 7 }) },
      { id: 2, charaId: 1010, rankScore: 18000, aptitudes: makeApt({ short: 7, dirt: 7 }) },
      { id: 3, charaId: 1061, rankScore: 17200, aptitudes: makeApt({ short: 7 }) },
      // B-short Maruzensky (should be added to sprint fallback)
      { id: 4, charaId: 1004, rankScore: 17400, aptitudes: makeApt({ short: 6 }) },
      // 6 A/S Mile chars + 1 B-mile extra char (mile should NOT get B fallback)
      { id: 10, charaId: 2001, rankScore: 18000, aptitudes: makeApt() },
      { id: 11, charaId: 2002, rankScore: 18000, aptitudes: makeApt() },
      { id: 12, charaId: 2003, rankScore: 18000, aptitudes: makeApt() },
      { id: 13, charaId: 2004, rankScore: 18000, aptitudes: makeApt() },
      { id: 14, charaId: 2005, rankScore: 18000, aptitudes: makeApt() },
      { id: 15, charaId: 2006, rankScore: 18000, aptitudes: makeApt() },
      { id: 16, charaId: 2007, rankScore: 19000, aptitudes: makeApt({ mile: 6 }) },
    ];
    const baseJobs = [
      { track: "sprint" as const, veteranId: 1, style: 1 },
      { track: "sprint" as const, veteranId: 2, style: 2 },
      { track: "sprint" as const, veteranId: 3, style: 3 },
      { track: "mile" as const, veteranId: 10, style: 1 },
      { track: "mile" as const, veteranId: 11, style: 1 },
      { track: "mile" as const, veteranId: 12, style: 2 },
      { track: "mile" as const, veteranId: 13, style: 2 },
      { track: "mile" as const, veteranId: 14, style: 3 },
      { track: "mile" as const, veteranId: 15, style: 4 },
    ];

    const { jobs, fallbackJobs } = augmentFallbackR1Jobs({ veterans }, baseJobs);
    expect(fallbackJobs.some((j) => j.track === "sprint" && j.veteranId === 4)).toBe(true);
    expect(jobs.some((j) => j.track === "mile" && j.veteranId === 16)).toBe(false);
  });
});

describe("computeWorkerCount and pool crash recovery", () => {
  afterEach(() => {
    resetWasmWorkerPool();
    vi.unstubAllGlobals();
  });

  it("caps worker count on mobile, touch, and low-RAM devices while allowing up to 8 on desktop", () => {
    expect(
      computeWorkerCount({
        hardwareConcurrency: 8,
        userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)",
        maxTouchPoints: 5,
      }),
    ).toBe(2);

    // iPadOS desktop-mode Safari reports Macintosh UA with maxTouchPoints > 1
    expect(
      computeWorkerCount({
        hardwareConcurrency: 8,
        userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)",
        maxTouchPoints: 5,
      }),
    ).toBe(2);

    expect(
      computeWorkerCount({
        hardwareConcurrency: 12,
        userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64)",
        maxTouchPoints: 10,
        deviceMemory: 8,
      }),
    ).toBe(4);

    expect(
      computeWorkerCount({
        hardwareConcurrency: 16,
        userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64)",
        maxTouchPoints: 0,
        deviceMemory: 16,
      }),
    ).toBe(8);
  });

  it("terminates pool and resets poolPromise when a worker crashes post-init", async () => {
    const created: Array<{
      onmessage: ((ev: any) => void) | null;
      onerror: ((ev: any) => void) | null;
      terminated: boolean;
      postMessage: (msg: any) => void;
      terminate: () => void;
    }> = [];

    let crashNextScoreCall = true;

    class FakeWorker {
      onmessage: ((ev: any) => void) | null = null;
      onerror: ((ev: any) => void) | null = null;
      onmessageerror: (() => void) | null = null;
      terminated = false;

      constructor() {
        created.push(this);
      }

      postMessage(msg: { id: number; type: string }) {
        queueMicrotask(() => {
          if (this.terminated) return;
          if (msg.type === "init") {
            this.onmessage?.({ data: { id: msg.id, ok: true, result: "{}" } });
          } else if (msg.type === "score_team") {
            if (crashNextScoreCall) {
              crashNextScoreCall = false;
              this.onerror?.({ message: "Out of memory" });
            } else {
              this.onmessage?.({ data: { id: msg.id, ok: true, result: JSON.stringify({ meanScore: 123456 }) } });
            }
          }
        });
      }

      terminate() {
        this.terminated = true;
      }
    }

    vi.stubGlobal("Worker", FakeWorker);
    vi.stubGlobal("window", { location: { href: "https://example.com/uma-legacy/" } });
    vi.stubGlobal("navigator", {
      hardwareConcurrency: 4,
      userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)",
      maxTouchPoints: 5,
    });
    vi.stubGlobal("fetch", async () => ({
      ok: true,
      status: 200,
      arrayBuffer: async () => new Uint8Array([0x1f, 0x8b, 0x08, 0x00]).buffer,
    }));

    // First call initializes pool (2 workers on mobile), then worker[0] crashes on score_team
    await expect(runWasmScoreTeam({ veterans: [], slots: {} })).rejects.toThrow("Out of memory");
    expect(created).toHaveLength(2);
    expect(created.every((w) => w.terminated)).toBe(true);

    // Next call spawns a fresh pool of 2 workers and succeeds
    const recovered = await runWasmScoreTeam({ veterans: [], slots: {} });
    expect(recovered.meanScore).toBe(123456);
    expect(created).toHaveLength(4);
  });
});
