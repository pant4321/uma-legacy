import { describe, expect, it } from "vitest";
import {
  buildTtConfigKey,
  buildTtSlotsKey,
  slotsFromSimResponse,
  TeamResultCache,
} from "./ttTeamCache";
import type { TeamSimResponse } from "./ttSim";

function mockTeam(meanScore: number, sprintIds = [1, 2, 3]): TeamSimResponse {
  return {
    matchesSimulated: 50,
    supportBonusPct: 0,
    oppMargin: 5000,
    mood: 4,
    meanScore,
    p90Score: meanScore + 5000,
    maxScore: meanScore + 9000,
    totalRating: 250000,
    avgRating: 16667,
    opponentBonusPct: 140,
    distinctStyles: 12,
    warnings: [],
    tracks: {
      sprint: {
        track: "sprint",
        winPct: 60,
        trioPct: 10,
        top5AllPct: 50,
        trackRating: 50000,
        distinctStyles: 3,
        avgBaseScore: 100000,
        avgSkillPts: 30000,
        runners: sprintIds.map((id, i) => ({
          id,
          charaId: 1000 + id,
          name: `Runner ${id}`,
          title: "",
          style: i === 0 ? "front" : i === 1 ? "pace" : "late",
          isAce: i === 0,
          rankScore: 17000,
          avgIndivPts: 20000,
          avgBasePts: 10000,
          avgSkillPts: 10000,
          avgFinish: 2.0,
          top3Pct: 70,
          rushPct: 5,
        })),
      },
    } as TeamSimResponse["tracks"],
  };
}

describe("ttTeamCache", () => {
  it("normalizes lock/swap order in buildTtConfigKey", () => {
    const a = buildTtConfigKey("186:1:186", {
      mode: "expected",
      supportBonusPct: 20,
      oppMargin: 5000,
      allowDupStyle: true,
      mood: 4,
      locks: [
        { track: "dirt", veteranId: 92, style: "pace" },
        { track: "sprint", veteranId: 556, style: "front" },
      ],
    });
    const b = buildTtConfigKey("186:1:186", {
      mode: "expected",
      supportBonusPct: 20,
      oppMargin: 5000,
      allowDupStyle: true,
      mood: 4,
      locks: [
        { track: "sprint", veteranId: 556, style: "front" },
        { track: "dirt", veteranId: 92, style: "pace" },
      ],
    });
    expect(a).toBe(b);
  });

  it("matches slots key on swap-back and differentiates settings changes", () => {
    const teamA = mockTeam(700000, [10, 20, 30]);
    const slotsA = slotsFromSimResponse(teamA);
    const keyA1 = buildTtSlotsKey("186:1:186", { supportBonusPct: 0, oppMargin: 5000, mood: 4 }, slotsA);
    const keyA2 = buildTtSlotsKey("186:1:186", { supportBonusPct: 0, oppMargin: 5000, mood: 4 }, {
      ...slotsA,
      sprint: [
        { veteranId: 10, style: "front", isAce: true },
        { veteranId: 20, style: "pace", isAce: false },
        { veteranId: 30, style: "late", isAce: false },
      ],
    });
    const keyDiffBonus = buildTtSlotsKey("186:1:186", { supportBonusPct: 20, oppMargin: 5000, mood: 4 }, slotsA);

    expect(keyA1).toBe(keyA2);
    expect(keyDiffBonus).not.toBe(keyA1);
  });

  it("caches and evicts bounded team results", () => {
    const cache = new TeamResultCache(2);
    const t1 = mockTeam(100);
    const t2 = mockTeam(200);
    const t3 = mockTeam(300);

    cache.set("k1", t1);
    cache.set("k2", t2);
    // Touch k1 so k2 becomes least recently used
    expect(cache.get("k1")).toBe(t1);

    cache.set("k3", t3);
    expect(cache.size).toBe(2);
    expect(cache.get("k1")).toBe(t1);
    expect(cache.get("k2")).toBeUndefined();
    expect(cache.get("k3")).toBe(t3);

    cache.clear();
    expect(cache.size).toBe(0);
  });
});
