import { describe, expect, it } from "vitest";
import { solveFinalistsFromR2, type CandidateScoreItem } from "./ttWasmClient";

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
