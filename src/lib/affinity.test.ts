import { describe, expect, it } from "vitest";
import sample from "../data/sample-roster.json";
import { computeAffinity, pairRelationPoints, sharedG1SaddleCount, tripleRelationPoints } from "./affinity";
import { inheritChance } from "./inherit";
import { parseDump } from "./parseDump";

const veterans = parseDump(sample);

describe("affinity engine", () => {
  it("computes pairwise and triple relation points accurately", () => {
    // Narita Taishin (1050) <-> Gold Ship (1007)
    expect(pairRelationPoints(1050, 1007)).toBe(30);
    // Triple relation across Taishin (1050), Gold Ship (1007), Narita Brian (1016)
    expect(tripleRelationPoints(1050, 1007, 1016)).toBe(21);
    // Same character anywhere yields 0 triple relation points
    expect(tripleRelationPoints(1050, 1007, 1050)).toBe(0);
    expect(pairRelationPoints(1050, 1050)).toBe(0);
  });

  it("counts G1 race saddle overlaps only for G1 race IDs", () => {
    // 10 (Arima Kinen), 15 (Tenno Autumn) are G1; 50 (G2/G3) is ignored
    expect(sharedG1SaddleCount([10, 15, 50], [10, 15, 16, 50])).toBe(2);
    expect(sharedG1SaddleCount([10, 10, 15], [10, 12])).toBe(1);
  });

  it("computes single-parent and paired two-parent affinity with G1 race bonuses", () => {
    const p1 = structuredClone(veterans[0]);
    p1.charaId = 1007; // Gold Ship
    p1.winSaddleIds = [10, 15, 18];
    p1.family = [
      { ...p1.family[0], slot: "parent1", charaId: 1016, winSaddleIds: [10, 15] }, // +21 triple + 6 race
      { ...p1.family[0], slot: "parent2", charaId: 1006, winSaddleIds: [18] }, // +18 triple + 3 race
    ];

    const single = computeAffinity(1050, p1);
    expect(single.basePair).toBe(30);
    expect(single.gp1Triple).toBe(21);
    expect(single.gp2Triple).toBe(18);
    expect(single.raceP1Gp1).toBe(6);
    expect(single.raceP1Gp2).toBe(3);
    expect(single.total).toBe(78);
    expect(single.grade).toBe("○");

    const p2 = structuredClone(veterans[0]);
    p2.charaId = 1026; // Mihono Bourbon or Narita Brian / Air Shakur
    p2.winSaddleIds = [10, 15, 16];
    p2.family = [];

    const paired = computeAffinity(1050, p1, p2);
    expect(paired.sharedSaddlesP1P2).toBe(2); // 10 & 15
    expect(paired.total).toBeGreaterThan(single.total);
  });

  it("scales inheritChance by (1 + affinity / 100)", () => {
    const zeroAff = inheritChance(4, 3, 0, 0, 0);
    const highAff = inheritChance(4, 3, 0, 0, 150);
    expect(zeroAff).toBeCloseTo(17.19, 2);
    // 0.09 * (1 + 1.5) = 0.225 per roll; two rolls -> 1 - (1 - 0.225)^2 = 39.9375%
    expect(highAff).toBeCloseTo(39.94, 2);
  });
});
