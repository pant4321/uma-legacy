import { describe, expect, it } from "vitest";
import { generateCmCandidateComps } from "./cmOptimizer";
import { cmGapMargin95, type CmScreenResult, type ScreenedCandidate } from "./cmTypes";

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
