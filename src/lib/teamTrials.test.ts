import { describe, expect, it } from "vitest";
import type { Veteran } from "../types";
import {
  buildCompactCalibrationBundle,
  computeCourseSurvival,
  computeOpponentBonus,
  emptyCalibrationBundle,
  evaluateConditionFallback,
  evaluateRunnerForSlot,
  optimizeTeamTrials,
  scoreCustomTeamTrials,
  uniqueSkillBasePoints,
} from "./teamTrials";

function makeVet(overrides: Partial<Veteran>): Veteran {
  return {
    id: 1,
    cardId: 100101,
    charaId: 1001,
    name: "Test Uma",
    title: "Test Title",
    talentLevel: 5,
    rarity: 3,
    rank: 25,
    rankScore: 21000,
    speed: 1450,
    stamina: 850,
    power: 1100,
    guts: 550,
    wit: 1000,
    aptitudes: {
      short: 7,
      mile: 7,
      middle: 7,
      long: 7,
      turf: 7,
      dirt: 7,
      nige: 7,
      senko: 7,
      sashi: 7,
      oikomi: 7,
    },
    skills: [
      { id: 100011, name: "Unique Test", level: 4 },
      { id: 200331, name: "Professor of Curvature", level: 1 },
    ],
    sparks: [],
    family: [],
    winSaddleCount: 0,
    createdAt: 0,
    createdText: "2026-12-01",
    whiteCount: 0,
    whiteParentCount: 0,
    whiteStars: 0,
    whiteParentStars: 0,
    ...overrides,
  };
}

describe("teamTrials scoring and optimizer", () => {
  it("computes unique skill points per rarity and level", () => {
    expect(uniqueSkillBasePoints(2, 1)).toBe(1500);
    expect(uniqueSkillBasePoints(3, 1)).toBe(2000);
    expect(uniqueSkillBasePoints(3, 5)).toBe(2500);
    expect(uniqueSkillBasePoints(4, 10)).toBe(3000);
  });

  it("uses bundled skills.json for gold and recovery classification when calibration is empty", () => {
    const empty = emptyCalibrationBundle();
    const vet = makeVet({
      stamina: 950,
      skills: [
        { id: 100011, name: "Unique Test", level: 3 },
        { id: 200331, name: "Professor of Curvature", level: 1 }, // gold
        { id: 200351, name: "Swinging Maestro", level: 1 }, // gold recovery
        { id: 900321, name: "U=ma2", level: 1 }, // inherited recovery unique
      ],
    });
    const ev = evaluateRunnerForSlot(vet, "medium", "pace", empty);
    expect(ev).not.toBeNull();
    expect(ev!.activeGoldCount).toBe(2);
    const maestro = ev!.skills.find((s) => s.id === 200351);
    expect(maestro?.kind).toBe("gold");
    expect(maestro?.basePoints).toBe(1200);
  });

  it("does not misclassify 1002x greens as recoveries or × debuffs as evos, while crediting +Stamina greens", () => {
    const empty = emptyCalibrationBundle();
    // 200031 Tokyo Racecourse ◎ (iconId 10021) is Passive +60 Sta, NOT a recovery;
    // 200333 Corner Adept × (iconId 20014) is a debuff, NOT a 1200-pt evo.
    const xmasOguriWithGreens = makeVet({
      cardId: 100602,
      stamina: 950,
      skills: [
        { id: 110061, name: "Festive Miracle", level: 4 },
        { id: 200031, name: "Tokyo Racecourse ◎", level: 1 },
        { id: 200131, name: "Standard Distance ◎", level: 1 },
        { id: 200351, name: "Swinging Maestro", level: 1 }, // only 1 real recovery
        { id: 200333, name: "Corner Adept ×", level: 1 },
      ],
    });
    const ev = evaluateRunnerForSlot(xmasOguriWithGreens, "long", "pace", empty);
    expect(ev).not.toBeNull();
    const cornerDebuff = ev!.skills.find((s) => s.id === 200333);
    expect(cornerDebuff?.kind).toBe("white");
    expect(cornerDebuff?.basePoints).toBe(500);

    // Only 1 real recovery => Festive Miracle must remain at insufficient (<3) rate 0.05
    const unique = ev!.skills.find((s) => s.id === 110061);
    expect(unique?.effectiveRate).toBe(0.05);

    // Compare stamina survival on Long with vs without +Stamina green (200131 Standard Distance ◎)
    const baseVet = makeVet({
      stamina: 1100,
      guts: 700,
      skills: [{ id: 100011, name: "Unique Test", level: 3 }],
    });
    const greenVet = makeVet({
      stamina: 1100,
      guts: 700,
      skills: [
        { id: 100011, name: "Unique Test", level: 3 },
        { id: 200131, name: "Standard Distance ◎", level: 1 },
      ],
    });
    const baseEval = evaluateRunnerForSlot(baseVet, "long", "end", empty);
    const greenEval = evaluateRunnerForSlot(greenVet, "long", "end", empty);
    expect(greenEval!.staminaSurvivalRate).toBeGreaterThanOrEqual(baseEval!.staminaSurvivalRate);
  });

  it("splits @ OR-branches cleanly in condition fallback without cross-clause leaks", () => {
    const bundle = buildCompactCalibrationBundle(null, [
      {
        id: 299991,
        rarity: 2,
        condition_groups: [
          { condition: "distance_type==2&running_style==1@distance_type==3&running_style==2" },
        ],
      },
    ]);

    // Valid branches: (mile, front) and (medium, pace)
    expect(evaluateConditionFallback(bundle.skillMeta["299991"], "Test", "mile", "front").rate).toBeGreaterThan(0);
    expect(evaluateConditionFallback(bundle.skillMeta["299991"], "Test", "medium", "pace").rate).toBeGreaterThan(0);

    // Invalid cross-clause combinations must auto-zero!
    expect(evaluateConditionFallback(bundle.skillMeta["299991"], "Test", "mile", "pace").rate).toBe(0);
    expect(evaluateConditionFallback(bundle.skillMeta["299991"], "Test", "medium", "front").rate).toBe(0);
  });

  it("flags unknown/uncalibrated skills while auto-zeroing dead ones", () => {
    const bundle = buildCompactCalibrationBundle(
      {
        generatedAt: "2026-10-24T00:00:00Z",
        skills: {
          "200331": {
            wisdomGated: true,
            contexts: { mile: { pace: { rate: 0.95 } } },
          },
        },
      },
      [
        { id: 200331, rarity: 2, condition_groups: [{ condition: "corner!=0" }] },
        { id: 299001, rarity: 2, condition_groups: [{ condition: "distance_type==4" }] },
        { id: 299002, rarity: 2, condition_groups: [{ condition: "phase==2" }] },
      ],
    );

    const vet = makeVet({
      skills: [
        { id: 100011, name: "Unique Test", level: 3 },
        { id: 200331, name: "Professor of Curvature", level: 1 },
        { id: 299001, name: "Long Only Unknown", level: 1 },
        { id: 299002, name: "Valid Unknown Gold", level: 1 },
      ],
    });

    const res = evaluateRunnerForSlot(vet, "mile", "pace", bundle);
    expect(res).not.toBeNull();
    expect(res!.deadSkillCount).toBe(1);
    expect(res!.unknownSkillCount).toBe(1);
    expect(res!.unknownSkillNames).toEqual(["Valid Unknown Gold"]);
  });

  it("computes HP-formula course survival by style, recoveries, and opponent bonus", () => {
    const paceSurv = computeCourseSurvival({
      track: "medium",
      style: "pace",
      speed: 1450,
      stamina: 900,
      guts: 650,
      activeGoldRecoveries: 0,
      activeWhiteRecoveries: 0,
    });
    const lateSurv = computeCourseSurvival({
      track: "medium",
      style: "late",
      speed: 1450,
      stamina: 900,
      guts: 650,
      activeGoldRecoveries: 0,
      activeWhiteRecoveries: 0,
    });
    expect(paceSurv.avgRequiredStamina).toBeGreaterThan(lateSurv.avgRequiredStamina);
    expect(lateSurv.survivalRate).toBeGreaterThanOrEqual(paceSurv.survivalRate);

    const midLong = computeCourseSurvival({
      track: "long",
      style: "end",
      speed: 1300,
      stamina: 1150,
      guts: 700,
      activeGoldRecoveries: 0,
      activeWhiteRecoveries: 0,
    });
    expect(midLong.maxSurvivedDistance).toBe(2600);
    expect(midLong.survivalRate).toBeCloseTo(7 / 12, 1);

    const tankLong = computeCourseSurvival({
      track: "long",
      style: "end",
      speed: 1300,
      stamina: 1150,
      guts: 700,
      activeGoldRecoveries: 2,
      activeWhiteRecoveries: 0,
    });
    expect(tankLong.survivalRate).toBeGreaterThan(midLong.survivalRate);
    expect(computeOpponentBonus(285000, 5000)).toBeCloseTo(285 / 195, 4);
  });

  it("optimizes 15 distinct characters, computes accurate partial avgRating, and emits warnings", () => {
    const bundle = buildCompactCalibrationBundle(null, []);
    const roster: Veteran[] = Array.from({ length: 18 }, (_, i) =>
      makeVet({
        id: 100 + i,
        charaId: 2000 + i,
        name: `Uma ${i + 1}`,
        rankScore: 20000 + i * 200,
      }),
    );

    const opt = optimizeTeamTrials(roster, bundle, {
      locks: [
        { track: "sprint", veteranId: 100, style: "front" },
        { track: "mile", veteranId: 9999 }, // nonexistent ID -> warning
      ],
    });

    const usedCharaIds = new Set<number>();
    for (const tr of Object.values(opt.tracks)) {
      expect(tr.runners.length).toBe(3);
      for (const r of tr.runners) usedCharaIds.add(r.veteran.charaId);
    }
    expect(usedCharaIds.size).toBe(15);
    expect(opt.runnerCount).toBe(15);
    expect(opt.warnings.some((w) => w.includes("9999"))).toBe(true);

    // Partial custom team (3 runners) should divide avgRating by 3, not 15, and warn on duplicate chara
    const custom = scoreCustomTeamTrials(roster, bundle, {
      sprint: [
        { veteranId: 100, style: "front", isAce: true },
        { veteranId: 101, style: "pace" },
        { veteranId: 102, style: "late" },
      ],
      mile: [{ veteranId: 100, style: "front" }],
    });
    expect(custom.runnerCount).toBe(4);
    expect(custom.avgRating).toBe(Math.round(custom.totalRating / 4));
    expect(custom.warnings.some((w) => w.includes("Duplicate base character"))).toBe(true);
  });

  it("models inherited 910071 and own 110071 564 Escapades gold-skill rescue probabilities", () => {
    const bundle = buildCompactCalibrationBundle(
      {
        generatedAt: "2026-10-24T00:00:00Z",
        skills: {
          "200331": { wisdomGated: true, contexts: { medium: { pace: { rate: 0.9 } } } },
          "200531": { wisdomGated: true, contexts: { medium: { pace: { rate: 0 } } } }, // front-only dead gold
          "200431": { wisdomGated: true, contexts: { medium: { pace: { rate: 1 } } } }, // Concentration (gate start)
        },
      },
      [
        { id: 200331, rarity: 2, icon_id: 20012, condition_groups: [{ condition: "corner!=0" }] },
        { id: 200531, rarity: 2, icon_id: 20042, condition_groups: [{ condition: "running_style==1" }] },
        { id: 200431, rarity: 2, icon_id: 20062, condition_groups: [{ condition: "always==1" }] },
      ],
    );

    const wit = 900; // witEff = 1 - 90/900 = 0.9
    // 1) No eligible gold skills -> only 500 * 0.9 = 450 (Concentration is excluded)
    const noGold = makeVet({
      wit,
      skills: [
        { id: 100011, name: "Unique Test", level: 3 },
        { id: 200431, name: "Concentration", level: 1 },
        { id: 910071, name: "564 Escapades", level: 1 },
      ],
    });
    const evNoGold = evaluateRunnerForSlot(noGold, "medium", "pace", bundle)!;
    expect(evNoGold.skills.find((s) => s.id === 910071)!.expectedPoints).toBeCloseTo(450, 2);

    // 2) Active gold (0.9 * 0.9 = 0.81) -> miss chance 0.19 => 450 + 1200 * 0.9 * 0.19 = 655.2
    const activeGold = makeVet({
      wit,
      skills: [
        { id: 100011, name: "Unique Test", level: 3 },
        { id: 200331, name: "Professor of Curvature", level: 1 },
        { id: 910071, name: "564 Escapades", level: 1 },
      ],
    });
    const evActiveGold = evaluateRunnerForSlot(activeGold, "medium", "pace", bundle)!;
    expect(evActiveGold.skills.find((s) => s.id === 910071)!.expectedPoints).toBeCloseTo(
      450 + 1200 * 0.9 * (1 - 0.81),
      2,
    );

    // 3) Guaranteed-unused dead gold (Taking the Lead on Pace) -> 100% rescue => 450 + 1080 = 1530
    const deadGold = makeVet({
      wit,
      skills: [
        { id: 100011, name: "Unique Test", level: 3 },
        { id: 200331, name: "Professor of Curvature", level: 1 },
        { id: 200531, name: "Taking the Lead", level: 1 },
        { id: 910071, name: "564 Escapades", level: 1 },
      ],
    });
    const evDeadGold = evaluateRunnerForSlot(deadGold, "medium", "pace", bundle)!;
    expect(evDeadGold.skills.find((s) => s.id === 910071)!.expectedPoints).toBeCloseTo(1530, 2);

    // 4) Own Summer Gold Ship (110071) scales up to 2 unused golds dynamically
    const golshi = makeVet({
      cardId: 100702,
      wit,
      skills: [
        { id: 110071, name: "564 Escapades", level: 4 },
        { id: 200531, name: "Taking the Lead", level: 1 },
        { id: 200331, name: "Professor of Curvature", level: 1 },
      ],
    });
    const evGolshi = evaluateRunnerForSlot(golshi, "medium", "pace", bundle)!;
    // base unique (1900 + 500) * 0.9 = 2160; expected rescues across {0, 0.81} = 1*0.81 + 2*0.19 = 1.19
    expect(evGolshi.skills.find((s) => s.id === 110071)!.expectedPoints).toBeCloseTo(
      2400 * 0.9 + 1200 * 0.9 * 1.19,
      2,
    );
  });

  it("collapses placementEv and top5Prob when stamina survival is 0% on Long", () => {
    const empty = emptyCalibrationBundle();
    const glassCannon = makeVet({
      speed: 1450,
      stamina: 400,
      power: 1000,
      guts: 500,
      wit: 900,
    });
    const durable = makeVet({
      speed: 1200,
      stamina: 1200,
      power: 900,
      guts: 700,
      wit: 900,
    });

    const glassEv = evaluateRunnerForSlot(glassCannon, "long", "front", empty)!;
    const durableEv = evaluateRunnerForSlot(durable, "long", "front", empty)!;

    expect(glassEv.staminaSurvivalRate).toBe(0);
    expect(glassEv.placementEv).toBe(800);
    expect(glassEv.top5Prob).toBeCloseTo(0.03, 3);
    expect(durableEv.indivBaseScore).toBeGreaterThan(glassEv.indivBaseScore);
  });
});
