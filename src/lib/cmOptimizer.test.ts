import { describe, expect, it } from "vitest";
import { trio, styleScore, pairedP, pairedRound, screeningPlan, finalists, promoteTeams, generateCmCandidateComps, refineDebuffers, buildTopPoolComps, buildStyleVariantsForTrios, type VeteranLike } from "./cmOptimizer";
import { mergeCmCompEvals, type CmComp, cmGapMargin95, type CmCompEval, type CmScreenResult, type ScreenedCandidate } from "./cmTypes";

function candidate(vetId: number, charaId = vetId, role: ScreenedCandidate["role"] = "ace"): ScreenedCandidate {
  return {
    vetId, charaId, style: 1, role, score: role === "ace" ? 10 : 0,
    soloWinRate: 0, soloTop3Rate: 0, soloHpRate: 1,
    goldDebuffs: 0, whiteDebuffs: 0, hasRunaway: false, locked: false,
  };
}

function screen(aces: ScreenedCandidate[], supports: ScreenedCandidate[] = []): CmScreenResult {
  return { aces, supports, totalVeterans: aces.length + supports.length,
    screenedPairs: aces.length, filteredPoolSize: 50, lowSampleWarning: false };
}

describe("CM selection", () => {
  it("keeps distinct characters ahead of repeat builds, including with a lock", () => {
    const pool = screen([...Array.from({ length: 14 }, (_, i) => candidate(i + 1, 1)), candidate(15), candidate(16)]);
    expect(generateCmCandidateComps(pool)[0].vetIds).toEqual([1, 15, 16]);
    expect(generateCmCandidateComps(pool, [{ vetId: 12, style: 4 }])).toMatchObject([
      { vetIds: [12, 15, 16], styles: [4, 1, 1] },
    ]);
    expect(() => generateCmCandidateComps(pool, [{ vetId: 99 }])).toThrow(/99/);
    expect(() => generateCmCandidateComps(pool, [{ vetId: 1 }, { vetId: 2 }])).toThrow(/distinct/);
  });

  it("tests a strong alternate build even with ten other characters and high-scoring supports", () => {
    const aces = [candidate(1), candidate(2, 1), ...Array.from({ length: 12 }, (_, i) => candidate(i + 3))];
    const supports = Array.from({ length: 8 }, (_, i) => ({
      ...candidate(100 + i, 100 + i, "debuffer"), score: 30 - i,
    }));
    const teams = generateCmCandidateComps(screen(aces, supports));
    expect(teams).toHaveLength(80);
    expect(teams.some(c => c.vetIds.join() === "2,100,101")).toBe(true);
    expect(teams.every(c => !(c.vetIds.includes(1) && c.vetIds.includes(2)))).toBe(true);
    expect(teams.filter(c => c.vetIds.every(id => id < 100)).length).toBeGreaterThan(10);
  });

  it("reserves role mixes even when triple aces could fill the entire budget", () => {
    const pool = screen(Array.from({ length: 10 }, (_, i) => candidate(i + 1)), [
      candidate(11, 11, "debuffer"), candidate(12, 12, "debuffer"),
      candidate(13, 13, "front_helper"), candidate(14, 14, "runaway"),
    ]);
    const teams = generateCmCandidateComps(pool).map(c => c.vetIds);
    expect(teams).toHaveLength(80);
    expect(new Set(teams.map(t => t.join())).size).toBe(80);
    for (const ids of [[], [11], [11, 12], [13], [14]]) {
      expect(teams.some(t => t.filter(id => id > 10).join() === ids.join())).toBe(true);
    }
  });

  it("widens simultaneous bounds for more finalists and shrinks them with more races", () => {
    expect(cmGapMargin95(1000, 5)).toBeCloseTo(0.10947, 4);
    expect(cmGapMargin95(1000, 2)).toBeLessThan(cmGapMargin95(1000, 5));
    expect(cmGapMargin95(4000, 5)).toBeCloseTo(cmGapMargin95(1000, 5) / 2);
  });
});

it("tests all style pairs including End Grass and Pace Rudolf while respecting locks", () => {
  const supports = [3123, 3132, 3148].map(id => ({
    ...candidate(id, id, "debuffer"), style: id === 3132 ? 2 as const : 3 as const,
  }));
  const veterans = [3123, 3132, 3148, 90001].map(id => ({
    id, charaId: id, aptitudes: { nige: 2, senko: 7, sashi: id === 3132 ? 6 : 7, oikomi: 3 },
  })) as VeteranLike[];
  const teams = generateCmCandidateComps(screen([candidate(90001)], supports))
    .filter(c => c.vetIds.includes(3132));
  const refined = refineDebuffers(teams, supports, veterans, []);
  expect(refined).toContainEqual(expect.objectContaining({
    vetIds: [3123, 3148, 90001], styles: [3, 2, 1],
  }));
  const pair = refined.filter(c => c.vetIds.join() === "3123,3148,90001");
  expect(new Set(pair.map(c => c.styles.join())).size).toBe(16);
  expect(pair.some(c => c.styles.join() === "4,3,1")).toBe(true);
  expect(refined.length).toBeLessThanOrEqual(48);
  expect(new Set(refined.map(c => c.id)).size).toBe(refined.length);
  const fixed = refineDebuffers(teams, supports, veterans, [{ vetId: 3132, style: 2 }]);
  expect(fixed.every(c => c.styles[c.vetIds.indexOf(3132)] === 2)).toBe(true);
});

it("gives two leading builds distinct support pairs despite duplicate high-prior supports", () => {
  const aces = Array.from({ length: 12 }, (_, i) => candidate(i + 1, i < 2 ? 1 : i + 1));
  const supports = [30, 30, 31, 32, 33, 33, 31, 32].map((charaId, i) => ({
    ...candidate(100 + i, charaId, "debuffer"), score: 16 - i,
  }));
  const teams = generateCmCandidateComps(screen(aces, supports));
  expect(teams).toHaveLength(80);
  for (const id of [1, 2]) {
    expect(teams.some(t => t.vetIds.join() === [id, 102, 103].join())).toBe(true);
  }
});

it("rechecks unlucky styles of the strongest complete trio without starving distinct teams", () => {
  const grid = (id: number, wins: number) => Array.from({ length: 16 }, (_, i) => ({
    id: id + "_" + i, vetIds: [id, 101, 102], styles: [2, 1 + Math.floor(i / 4), 1 + i % 4],
    teamWins: i === 15 ? 1 : wins, races: 45,
  } as CmCompEval));
  const strong = grid(1, 19);
  const distinct = Array.from({ length: 10 }, (_, i) => grid(i + 3, 12)[0]);
  const ranked = [...strong, ...grid(2, 17), ...distinct].sort((a, b) => b.teamWins - a.teamWins);
  const promoted = promoteTeams(ranked, 20);
  expect(promoted).toContain(strong[15]);
  expect(promoted).toContain(distinct[0]);
  expect(promoted.length).toBeLessThanOrEqual(35);
});

it("extends close finals within budget and keeps a clear cutoff", () => {
  const rows = (wins: number[]) => wins.map(teamWins => ({ teamWins, races: 160 } as CmCompEval));
  expect(finalists(rows([61, 60, 59, 58, 57, 57, 56, 55, 55, 54, 54]))).toHaveLength(10);
  expect(finalists(rows([61, 60, 59, 58, 57, 40]))).toHaveLength(5);
});

it("keeps two builds per costume and style plus distance S and locks", () => {
  const vets = Array.from({length: 80}, (_, id) => ({
    id, cardId: id === 1 ? 2 : 1, rankScore: id,
    aptitudes: {middle: id === 2 ? 8 : 7, turf: 7, nige: 1, senko: 7, sashi: id === 3 ? 8 : id === 4 ? 7 : 6, oikomi: 1},
  } as VeteranLike));
  const plan = screeningPlan(vets, "2,000 m - Turf", [{vetId: 0}]);
  expect(plan.keep).toEqual(new Set([0,1,2,3,4,78,79]));
  expect(plan.prune).toBe(true);
  expect(screeningPlan(vets, "", []).prune).toBe(false);
});

it("gives all ten leading builds four matched comparisons", () => {
  const aces = Array.from({length: 10}, (_, i) => candidate(i + 1));
  const supports = [20,21,22,23].map(id => candidate(id, id, "debuffer"));
  aces[0].score = 100;
  const teams = generateCmCandidateComps(screen(aces, supports));
  const exposure = aces.map(a => teams.filter(t => t.vetIds.includes(a.vetId)).length);
  expect(Math.max(...exposure) - Math.min(...exposure)).toBeLessThanOrEqual(3);
  for (const a of aces) {
    expect(teams.filter(t => t.vetIds[0] === a.vetId && t.vetIds[1] >= 20).length).toBeGreaterThanOrEqual(4);
  }
});

function outcomes(id: string, bits: string): CmCompEval {
  const winBits = Array(Math.ceil(bits.length / 8)).fill(0);
  for (let i = 0; i < bits.length; i++) if (bits[i] === "1") winBits[i >> 3] |= 1 << (i % 8);
  const zeros = () => [0, 0, 0] as [number, number, number];
  return { id, winBits, races: bits.length, teamWins: bits.split("1").length - 1,
    vetIds: [1,2,3], styles: [1,2,3], memberWins: zeros(), memberTop3: zeros(),
    memberHpSurvived: zeros(), memberFullSpurt: zeros(), memberUniqueProcs: zeros(),
    winsByArchetype: {}, filteredPoolSize: 10, lowSampleWarning: false };
}

it("concatenates packed races across unaligned worker shards", () => {
  const merged = mergeCmCompEvals([outcomes("a", "101"), outcomes("a", "0101011")]);
  expect(merged.winBits).toEqual(outcomes("a", "1010101011").winBits);
  expect(outcomes("a", "1".repeat(1000)).winBits).toHaveLength(125);
});

it("uses only discordant races and skips comparisons without paired data", () => {
  const a = outcomes("a", "1111100");
  const b = outcomes("b", "1000010");
  expect(pairedP(a,b)).toBeCloseTo(6/32, 14);
  expect(pairedP(a,{...b, winBits: undefined})).toBe(1);
});

it("stops clear losses and preserves contiguous schedules for close teams", async () => {
  const teams = ["a","b","c","e","f","d"].map(id => ({id} as CmComp));
  const calls: number[] = [];
  const result = await pairedRound(teams, 300, 500, async (active, n, base) => {
    calls.push(base);
    return active.map(({id},i) => outcomes(id, "1".repeat(id === "d" ? 0 : n-i).padEnd(n,"0")));
  });
  expect(calls).toEqual([500,650]);
  expect(result.stopped.map(e => [e.id,e.races])).toEqual([["d",150]]);
  expect(result.complete.map(e => e.races)).toEqual([300,300,300,300,300]);
});

it("compares long schedules even with more than 1000 discordant outcomes", () => {
  const left = outcomes("a", "1".repeat(800) + "0".repeat(700));
  const right = outcomes("b", "0".repeat(800) + "1".repeat(700));
  expect(pairedP(left, right)).toBeCloseTo(0.0053, 3);
  expect(pairedP(left, left)).toBe(1);
});

it("retains a rival when only four teams are significantly better", async () => {
  const teams = ["a","b","c","d","e","f"].map(id => ({id} as CmComp));
  const result = await pairedRound(teams, 300, 0, async (active, n) =>
    active.map(({id}, i) => outcomes(id, (i < 4 ? "1" : "0").repeat(n))));
  expect(result.complete).toHaveLength(6);
});

it("groups reordered teammates and rewards standout style trials", () => {
  const a = outcomes("a","1111000000");
  const b = outcomes("b","1100000000");
  expect(trio(a)).toBe(trio({...b,vetIds:[3,1,2]}));
  expect(styleScore([a,b])).toBeCloseTo(0.35);
});

it("keeps five distinct trios in finalists while retaining close runner-up styles of leading trios", () => {
  const make = (id: string, vetIds: [number, number, number], styles: [1|2|3|4, 1|2|3|4, 1|2|3|4], teamWins: number) =>
    ({ id, vetIds, styles, teamWins, races: 160 } as CmCompEval);
  const ranked = [
    make("g1", [1, 2, 3], [2, 3, 4], 62),
    make("g2", [1, 2, 3], [2, 3, 3], 61),
    make("g3", [1, 2, 3], [2, 4, 4], 60),
    make("g4", [1, 2, 3], [2, 4, 3], 59),
    make("g5", [1, 2, 3], [2, 1, 1], 30), // >2 SE behind g1, should be dropped
    make("t2", [1, 2, 4], [2, 3, 3], 55),
    make("t3", [1, 5, 3], [2, 1, 4], 54),
    make("t4", [6, 2, 3], [2, 3, 4], 53),
    make("t5", [7, 2, 3], [2, 3, 4], 52),
  ];
  const picked = finalists(ranked);
  expect(picked.map(e => e.id)).toEqual(["g1", "g2", "g3", "g4", "t2", "t3", "t4", "t5"]);
});

it("does not let style clones trigger early stopping of the top five distinct trios in pairedRound", async () => {
  const makeTeam = (id: string, vetIds: [number, number, number], styles: [1|2|3|4, 1|2|3|4, 1|2|3|4]) =>
    ({ id, vetIds, styles } as CmComp);
  const teams = [
    makeTeam("g1", [1, 2, 3], [2, 3, 4]),
    makeTeam("g2", [1, 2, 3], [2, 3, 3]),
    makeTeam("g3", [1, 2, 3], [2, 4, 4]),
    makeTeam("g4", [1, 2, 3], [2, 4, 3]),
    makeTeam("t2", [1, 2, 4], [2, 3, 3]),
    makeTeam("t3", [1, 5, 3], [2, 1, 4]),
    makeTeam("t4", [6, 2, 3], [2, 3, 4]),
    makeTeam("t5", [7, 2, 3], [2, 3, 4]),
  ];
  const result = await pairedRound(teams, 300, 0, async (active, n) =>
    active.map((c) => {
      // Only g1..g4 and t2 win; t3..t5 lose cleanly, yet t3..t5 are still top-5 distinct trios.
      const wins = c.id.startsWith("g") || c.id === "t2" ? n : 0;
      return { ...outcomes(c.id, (wins ? "1" : "0").repeat(n)), vetIds: c.vetIds, styles: c.styles };
    }),
  );
  const completedTrios = new Set(result.complete.map(trio));
  expect(completedTrios.size).toBe(5);
  expect(result.complete.map((e) => e.id)).toEqual(
    expect.arrayContaining(["g1", "t2", "t3", "t4", "t5"]),
  );

});

it("buildTopPoolComps exhaustively pairs top aces and top supports without prior-scale bias", () => {
  const mk = (id: number, ch: number, style: 1|2|3|4, role: ScreenedCandidate["role"], score: number): ScreenedCandidate =>
    ({ ...candidate(id, ch, role), style, score });
  const pool = screen(
    [mk(1, 101, 2, "ace", 0.55), mk(2, 102, 2, "ace", 0.45), mk(3, 103, 1, "ace", 0.35), mk(4, 104, 4, "ace", 0.25)],
    [mk(10, 201, 3, "debuffer", 0.50), mk(11, 202, 3, "debuffer", 0.48), mk(12, 203, 2, "debuffer", 0.25)],
  );
  const comps = buildTopPoolComps(pool, [], 5, 5);
  expect(comps.some(c => c.vetIds.includes(1) && c.vetIds.includes(3) && c.vetIds.includes(10))).toBe(true);
  expect(comps.some(c => c.vetIds.includes(1) && c.vetIds.includes(10) && c.vetIds.includes(11))).toBe(true);
  // Solo-carry (1-ace + 2-support) is restricted to top 3 aces
  expect(comps.some(c => c.vetIds.includes(4) && c.vetIds.includes(10) && c.vetIds.includes(11))).toBe(false);
});

it("buildStyleVariantsForTrios tests debuffer styles and multi-style aces while respecting style locks", () => {
  const mk = (id: number, ch: number, style: 1|2|3|4, role: ScreenedCandidate["role"], score: number): ScreenedCandidate =>
    ({ ...candidate(id, ch, role), style, score });
  const pool = screen(
    [mk(1, 101, 2, "ace", 0.5), mk(1, 101, 3, "ace", 0.45), mk(2, 102, 1, "ace", 0.4)],
    [mk(10, 201, 3, "debuffer", 0.5)],
  );
  const baseEval: CmCompEval = {
    id: "c_0", vetIds: [1, 2, 10], styles: [2, 1, 3],
    races: 90, teamWins: 45, memberWins: [30, 15, 0],
    memberTop3: [60, 40, 0], memberHpSurvived: [90, 60, 80],
    memberFullSpurt: [90, 70, 80], memberUniqueProcs: [45, 55, 20],
    winsByArchetype: {}, filteredPoolSize: 50, lowSampleWarning: false,
  };
  const variants = buildStyleVariantsForTrios([baseEval], pool, [{ vetId: 2, style: 1 }]);
  expect(variants.length).toBe(4);
  expect(variants.some(v => v.styles[2] === 4)).toBe(true);
  expect(variants.some(v => v.styles[0] === 3 && v.styles[2] === 3)).toBe(true);
  expect(variants.every(v => v.styles[1] === 1)).toBe(true);
});

