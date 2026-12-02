import { describe, expect, it } from "vitest";
import sample from "../data/sample-roster.json";
import { emptyFilter, evaluateRoster } from "./filter";
import { characterName } from "./names";
import { findBestPairs } from "./pairs";
import { parseDump } from "./parseDump";
import { compileUql, filterToUql, uqlToFilter } from "./uql";
import type { Veteran } from "../types";

const baseSample = parseDump(sample);

function makeSyntheticVeteran(
  id: number,
  charaId: number,
  name: string,
  sparks: Veteran["sparks"],
  opts?: {
    rankScore?: number;
    gp1CharaId?: number;
    gp2CharaId?: number;
    winSaddleIds?: number[];
    scenarioId?: number;
  },
): Veteran {
  const tpl = structuredClone(baseSample[0]);
  tpl.id = id;
  tpl.charaId = charaId;
  tpl.name = name;
  tpl.rankScore = opts?.rankScore ?? 18000;
  tpl.scenarioId = opts?.scenarioId ?? 2;
  tpl.winSaddleIds = opts?.winSaddleIds ?? [10, 12, 15, 16, 18];
  tpl.winSaddleCount = tpl.winSaddleIds.length;
  tpl.g1WinCount = tpl.winSaddleIds.length;
  tpl.family = [
    {
      slot: "parent1",
      cardId: (opts?.gp1CharaId ?? 1016) * 100 + 1,
      charaId: opts?.gp1CharaId ?? 1016,
      name: "GP1",
      title: "",
      talentLevel: 1,
      sparks: sparks.filter((s) => s.slot === "parent1"),
      winSaddleIds: [10, 15],
    },
    {
      slot: "parent2",
      cardId: (opts?.gp2CharaId ?? 1006) * 100 + 1,
      charaId: opts?.gp2CharaId ?? 1006,
      name: "GP2",
      title: "",
      talentLevel: 1,
      sparks: sparks.filter((s) => s.slot === "parent2"),
      winSaddleIds: [10, 18],
    },
  ];
  tpl.sparks = sparks;
  const whites = sparks.filter((s) => s.type === 4);
  tpl.whiteCount = new Set(whites.map((s) => s.name)).size;
  tpl.whiteStars = whites.reduce((a, b) => a + b.stars, 0);
  tpl.whiteParentCount = new Set(whites.filter((s) => s.slot === "self").map((s) => s.name)).size;
  tpl.whiteParentStars = whites.filter((s) => s.slot === "self").reduce((a, b) => a + b.stars, 0);
  return tpl;
}

describe("UQL and priority skill scoring", () => {
  const gs = makeSyntheticVeteran(1, 1007, "Gold Ship", [
    { factorId: 303, name: "Power", type: 1, stars: 3, slot: "self" },
    { factorId: 303, name: "Power", type: 1, stars: 3, slot: "parent1" },
    { factorId: 203, name: "Stamina", type: 1, stars: 3, slot: "parent2" },
    { factorId: 3303, name: "Medium", type: 2, stars: 3, slot: "self" },
    { factorId: 200642, name: "Straightaway Spurt", type: 4, stars: 3, slot: "self" },
    { factorId: 201202, name: "Medium Corners ○", type: 4, stars: 2, slot: "parent1" },
    { factorId: 200012, name: "Right-Handed ○", type: 4, stars: 2, slot: "self" },
    { factorId: 202002, name: "Playtime's Over!", type: 4, stars: 2, slot: "parent2" },
  ]);

  const rudolf = makeSyntheticVeteran(2, 1017, "Symboli Rudolf", [
    { factorId: 303, name: "Power", type: 1, stars: 3, slot: "self" },
    { factorId: 202, name: "Stamina", type: 1, stars: 2, slot: "parent1" },
    { factorId: 2402, name: "End Closer", type: 2, stars: 2, slot: "self" },
    { factorId: 201202, name: "Medium Corners ○", type: 4, stars: 2, slot: "self" },
  ]);

  const noOpt = makeSyntheticVeteran(3, 1013, "Mejiro McQueen", [
    { factorId: 303, name: "Power", type: 1, stars: 3, slot: "self" },
    { factorId: 303, name: "Power", type: 1, stars: 3, slot: "parent1" },
    { factorId: 203, name: "Stamina", type: 1, stars: 3, slot: "parent2" },
    { factorId: 3303, name: "Medium", type: 2, stars: 3, slot: "self" },
    { factorId: 201002, name: "Uma Stan", type: 4, stars: 2, slot: "self" },
  ]);

  const taishinSelf = makeSyntheticVeteran(4, 1050, "Narita Taishin", [
    { factorId: 303, name: "Power", type: 1, stars: 3, slot: "self" },
    { factorId: 303, name: "Power", type: 1, stars: 3, slot: "parent1" },
    { factorId: 203, name: "Stamina", type: 1, stars: 3, slot: "parent2" },
    { factorId: 3303, name: "Medium", type: 2, stars: 3, slot: "self" },
    { factorId: 200642, name: "Straightaway Spurt", type: 4, stars: 3, slot: "self" },
  ]);

  const pool = [gs, rudolf, noOpt, taishinSelf];

  it("evaluates uma.moe-style UQL query with arithmetic sums, priority whites, and affinity", () => {
    const uql = `target = Narita Taishin
and Power >= 3
and (Power + Stamina) >= 5
and (Medium >= 2 or End Closer >= 2 or Turf >= 2)
and affinity >= 40
and Followers < 999
and optional white in (Straightaway Spurt, Medium Corners ○, Right-Handed ○, priority = 0)
and lineage white in (Uma Stan, Playtime's Over!, priority = 1)
sort by score`;

    const filter = { ...emptyFilter(), mode: "uql" as const, uql };
    const result = evaluateRoster(pool, filter);

    expect(result.uqlDiagnostic?.state).toBe("valid");
    expect(result.effectiveTargetCharaId).toBe(1050);
    // Excludes taishinSelf (same chara) and noOpt (no optional white match); gs outranks rudolf on priority score
    expect(result.rows.map((r) => r.veteran.id)).toEqual([1, 2]);
    expect(result.rows[0].priority.score).toBeGreaterThan(result.rows[1].priority.score);
    expect(result.rows[0].affinity?.total).toBeGreaterThanOrEqual(40);
  });

  it("handles occurrences, character exclusions, race wins, and scenario filters", () => {
    const compiled = compileUql(
      `Power >= 2x and Main not in (Symboli Rudolf) and Scenario = Unity Cup and Race wins has (Arima Kinen)`,
    );
    expect(compiled.diagnostic.state).toBe("valid");
    expect(compiled.evaluate(gs).matches).toBe(true);
    expect(compiled.evaluate(rudolf).matches).toBe(false);
  });

  it("handles unquoted hyphenated skills like Right-Handed ○ and apostrophes like Playtime's Over!", () => {
    const filter = {
      ...emptyFilter(),
      mode: "uql" as const,
      uql: `optional white in (Right-Handed ○, Playtime's Over!, priority = 0)`,
    };
    const res = evaluateRoster([gs, noOpt], filter);
    expect(res.rows.map((r) => r.veteran.id)).toEqual([1]);
    expect(res.rows[0].priority.matchedKeys.has("4:Right-Handed ○")).toBe(true);
    expect(res.rows[0].priority.matchedKeys.has("4:Playtime's Over!")).toBe(true);
  });

  it("roundtrips visual filter -> UQL cleanly", () => {
    const f = emptyFilter();
    f.affinity = {
      targetCharaId: 1050,
      partnerVeteranId: null,
      partnerCharaId: null,
      excludeSameCharacter: true,
      minAffinity: 45,
    };
    f.priorities = [
      {
        id: "p0",
        mode: "optional",
        type: 4,
        kind: "Straightaway Spurt",
        minStars: 1,
        priority: 0,
      },
      {
        id: "p1",
        mode: "lineage",
        type: 4,
        kind: "Uma Stan",
        minStars: 1,
        priority: 1,
      },
    ];
    f.sort = "priorityScore";

    const uql = filterToUql(f, characterName);
    expect(uql).toContain("target = Narita Taishin");
    expect(uql).toContain("affinity >= 45");
    expect(uql).toContain("optional white in (Straightaway Spurt, priority = 0)");
    expect(uql).toContain("lineage white in (Uma Stan, priority = 1)");
    expect(uql).toContain("sort by score");

    const compiled = compileUql(uql);
    expect(compiled.diagnostic.state).toBe("valid");
    expect(compiled.diagnostic.priorities).toHaveLength(2);
  });

  it("finds top distinct-character 2-parent pairs", () => {
    const pairs = findBestPairs({
      targetCharaId: 1050,
      veterans: pool,
      priorities: [
        {
          id: "1",
          mode: "optional",
          type: 4,
          kind: "Straightaway Spurt",
          minStars: 1,
          priority: 0,
        },
      ],
    });
    expect(pairs.length).toBeGreaterThan(0);
    for (const pair of pairs) {
      expect(pair.p1.charaId).not.toBe(1050);
      expect(pair.p2.charaId).not.toBe(1050);
      expect(pair.p1.charaId).not.toBe(pair.p2.charaId);
    }
  });

  it("converts UQL queries back to Visual Builder FilterState cleanly", () => {
    const uql = `target = Narita Taishin
and Power >= 5
and (Power + Stamina) >= 8
and (Medium >= 2 or End Closer >= 2 or Turf >= 2)
and affinity >= 40
and White count >= 12
and Followers < 999
and optional white in (Straightaway Spurt, Medium Corners ○, priority = 0)
and lineage white in (Uma Stan, Playtime's Over!, priority = 1)
sort by score`;

    const conv = uqlToFilter(uql);
    expect(conv.ok).toBe(true);
    expect(conv.filter.mode).toBe("visual");
    expect(conv.filter.affinity?.targetCharaId).toBe(1050);
    expect(conv.filter.affinity?.minAffinity).toBe(40);
    expect(conv.filter.extras?.minWhiteCount).toBe(12);
    expect(conv.filter.sort).toBe("priorityScore");
    expect(conv.filter.tree.groups).toHaveLength(2);
    expect(conv.filter.tree.groups[0].join).toBe("and");
    expect(conv.filter.tree.groups[0].sparks[0]).toMatchObject({ type: 1, kind: "Power", minStars: 5 });
    expect(conv.filter.tree.groups[1].join).toBe("or");
    expect(conv.filter.tree.groups[1].sparks.map((s) => s.kind)).toEqual(["Medium", "End Closer", "Turf"]);
    expect(conv.filter.priorities).toHaveLength(4);
    expect(conv.skipped.some((s) => s.includes("Power + Stamina"))).toBe(true);
    expect(conv.skipped.some((s) => s.includes("Followers"))).toBe(true);
  });
});
