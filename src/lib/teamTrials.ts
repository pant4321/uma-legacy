import bundledSkillsRaw from "../data/skills.json";
import { APTITUDE_LETTERS, type Aptitudes, type Skill, type Veteran } from "../types";

type BundledSkillEntry = {
  name?: string;
  category?: string;
  iconId?: number;
};

const BUNDLED_SKILLS = bundledSkillsRaw as Record<string, BundledSkillEntry>;

export type TtTrack = "sprint" | "mile" | "medium" | "long" | "dirt";
export type TtStyle = "front" | "pace" | "late" | "end";
export type TtMode = "expected" | "ceiling" | "skills_only";
export type TtStatsWeight = "balanced" | "skills_only";

export const TT_TRACKS: TtTrack[] = ["sprint", "mile", "medium", "long", "dirt"];
export const TT_STYLES: TtStyle[] = ["front", "pace", "late", "end"];

export const TT_TRACK_LABELS: Record<TtTrack, string> = {
  sprint: "Sprint",
  mile: "Mile",
  medium: "Medium",
  long: "Long",
  dirt: "Dirt",
};

export const TT_STYLE_LABELS: Record<TtStyle, string> = {
  front: "Front",
  pace: "Pace",
  late: "Late",
  end: "End",
};

export type CourseDistanceWeight = { distance: number; weight: number };

/**
 * Observed Team Trials course distance distributions per track category.
 */
export const TT_COURSE_DISTANCES: Record<TtTrack, CourseDistanceWeight[]> = {
  sprint: [
    { distance: 1000, weight: 2 },
    { distance: 1200, weight: 9 },
    { distance: 1400, weight: 6 },
  ],
  mile: [
    { distance: 1500, weight: 1 },
    { distance: 1600, weight: 7 },
    { distance: 1800, weight: 9 },
  ],
  medium: [
    { distance: 2000, weight: 11 },
    { distance: 2200, weight: 5 },
    { distance: 2300, weight: 1 },
    { distance: 2400, weight: 4 },
  ],
  long: [
    { distance: 2500, weight: 2 },
    { distance: 2600, weight: 5 },
    { distance: 3000, weight: 2 },
    { distance: 3200, weight: 1 },
    { distance: 3400, weight: 1 },
    { distance: 3600, weight: 1 },
  ],
  dirt: [
    { distance: 1600, weight: 4 },
    { distance: 1700, weight: 4 },
    { distance: 1800, weight: 8 },
  ],
};

const STYLE_HP_COEFF: Record<TtStyle, number> = {
  front: 0.95,
  pace: 0.89,
  late: 1.0,
  end: 0.995,
};

const STYLE_PHASE_SPEED: Record<TtStyle, [number, number, number]> = {
  front: [1.0, 0.98, 0.962],
  pace: [0.978, 0.991, 0.975],
  late: [0.938, 0.998, 0.994],
  end: [0.931, 1.0, 0.997],
};

const TT_SPEED_BENCHMARKS: Record<TtTrack, number> = {
  sprint: 1550,
  mile: 1500,
  dirt: 1450,
  medium: 1400,
  long: 1250,
};

const DIST_APT_KEY: Record<TtTrack, keyof Aptitudes> = {
  sprint: "short",
  mile: "mile",
  medium: "middle",
  long: "long",
  dirt: "mile",
};

const STYLE_APT_KEY: Record<TtStyle, keyof Aptitudes> = {
  front: "nige",
  pace: "senko",
  late: "sashi",
  end: "oikomi",
};

const DIST_TYPE_ID: Record<TtTrack, number> = {
  sprint: 1,
  mile: 2,
  medium: 3,
  long: 4,
  dirt: 2,
};

const STYLE_TYPE_ID: Record<TtStyle, number> = {
  front: 1,
  pace: 2,
  late: 3,
  end: 4,
};

const GROUND_TYPE_ID: Record<TtTrack, number> = {
  sprint: 1,
  mile: 1,
  medium: 1,
  long: 1,
  dirt: 2,
};

export type CourseSurvivalResult = {
  survivalRate: number;
  maxSurvivedDistance: number;
  avgRequiredStamina: number;
  maxRequiredStamina: number;
};

export type CalibratedSkillEntry = {
  wisdomGated: boolean;
  contexts: Partial<Record<TtTrack, Partial<Record<TtStyle, { rate: number }>>>>;
};

export type CompactSkillMeta = {
  rarity: number;
  isRecovery: boolean;
  conditions: string[];
  isStaticGreen: boolean;
  iconId?: number;
};

export type CalibrationBundle = {
  generatedAt: string | null;
  skills: Record<string, CalibratedSkillEntry>;
  skillMeta: Record<string, CompactSkillMeta>;
};

export type SkillEvalStatus = "calibrated" | "dead" | "estimated" | "unique" | "inherited";

export type EvaluatedSkill = {
  id: number;
  name: string;
  level: number;
  kind: "unique" | "inherited" | "gold" | "evo" | "white";
  basePoints: number;
  rawRate: number;
  effectiveRate: number;
  expectedPoints: number;
  status: SkillEvalStatus;
  note?: string;
};

export type EvaluatedRunner = {
  veteran: Veteran;
  track: TtTrack;
  style: TtStyle;
  surfaceApt: string;
  distanceApt: string;
  styleApt: string;
  indivBaseScore: number;
  skillEv: number;
  strongStartEv: number;
  placementEv: number;
  rushPenaltyEv: number;
  top5Prob: number;
  activeGoldCount: number;
  deadSkillCount: number;
  unknownSkillCount: number;
  unknownSkillNames: string[];
  staminaSurvivalRate: number;
  maxSurvivedDistance: number;
  avgRequiredStamina: number;
  lowStamina: boolean;
  skills: EvaluatedSkill[];
};

export type TtSlotAssignment = EvaluatedRunner & {
  isAce: boolean;
  locked?: boolean;
};

export type TtTrackResult = {
  track: TtTrack;
  trackBaseScore: number;
  trackRating: number;
  distinctStyles: number;
  goodPositioningEv: number;
  teamPlacementEv: number;
  aceBonusEv: number;
  runners: TtSlotAssignment[];
  alternatives: EvaluatedRunner[];
};

export type TtLockSpec = {
  track: TtTrack;
  veteranId: number;
  style?: TtStyle;
};

export type TtOptimizeOptions = {
  mode?: TtMode;
  statsWeight?: TtStatsWeight;
  supportBonusPct?: number;
  oppMargin?: number;
  allowDupStyle?: boolean;
  locks?: TtLockSpec[];
  excludeVeteranIds?: number[];
};

export type TtTeamResult = {
  mode: TtMode;
  statsWeight: TtStatsWeight;
  supportBonusPct: number;
  oppMargin: number;
  calibrationDate: string | null;
  estimatedMatchScore: number;
  totalBaseScore: number;
  totalRating: number;
  avgRating: number;
  runnerCount: number;
  opponentBonusPct: number;
  totalMultiplier: number;
  distinctStyleCount: number;
  totalUnknownSkills: number;
  unknownSkillNames: string[];
  warnings: string[];
  tracks: Record<TtTrack, TtTrackResult>;
};

export type CustomSlotInput = {
  veteranId: number;
  style: TtStyle;
  isAce?: boolean;
};

export type RawSkillRecord = {
  id: number | string;
  rarity?: number;
  name_en?: string;
  icon_id?: number;
  iconid?: number;
  condition_groups?: {
    precondition?: string;
    condition?: string;
    effects?: { type?: number; value?: number }[];
  }[];
};

export function requiredHpForCourse(
  distance: number,
  speed: number,
  guts: number,
  style: TtStyle,
  groundMod = 1.0,
): number {
  const baseV = 20 - (distance - 2000) / 1000;
  const [p0, p1, p2] = STYLE_PHASE_SPEED[style];
  const v0 = baseV * p0;
  const v1 = baseV * p1;
  const spurtBase = baseV * p2 + Math.sqrt(500 * Math.max(speed, 1)) * 0.002;
  const v2 = (spurtBase + 0.01 * baseV) * 1.05 + Math.sqrt(500 * Math.max(speed, 1)) * 0.002;
  const gutsMod = 1 + 200 / Math.sqrt(600 * Math.max(guts, 1));

  const t0 = distance / 6 / v0;
  const t1 = (distance * 3) / 6 / v1;
  const t2 = (distance * 2) / 6 / v2;

  const drain0 = 20 * (Math.pow(v0 - baseV + 12, 2) / 144) * groundMod;
  const drain1 = 20 * (Math.pow(v1 - baseV + 12, 2) / 144) * groundMod;
  const drain2 = 20 * (Math.pow(v2 - baseV + 12, 2) / 144) * groundMod * gutsMod;

  return Math.max(0, drain0 * t0 + drain1 * t1 + drain2 * t2 - 35);
}

export function computeCourseSurvival(params: {
  track: TtTrack;
  style: TtStyle;
  speed: number;
  stamina: number;
  guts: number;
  activeGoldRecoveries: number;
  activeWhiteRecoveries: number;
  extraRecoveryFraction?: number;
  groundMod?: number;
}): CourseSurvivalResult {
  const courses = TT_COURSE_DISTANCES[params.track];
  const hpCoeff = STYLE_HP_COEFF[params.style];
  const groundMod = params.groundMod ?? 1.005;
  const recoveryFrac =
    0.055 * params.activeGoldRecoveries +
    0.015 * params.activeWhiteRecoveries +
    (params.extraRecoveryFraction ?? 0);

  let totalWeight = 0;
  let survivedWeight = 0;
  let maxSurvivedDistance = 0;
  let weightedReqStam = 0;
  let maxRequiredStamina = 0;

  for (const c of courses) {
    const reqHp = requiredHpForCourse(c.distance, params.speed, params.guts, params.style, groundMod);
    const maxHp = c.distance + 0.8 * hpCoeff * params.stamina;
    const availHp = maxHp * (1 + recoveryFrac);

    const reqRawStam = Math.max(0, (reqHp / (1 + recoveryFrac) - c.distance) / (0.8 * hpCoeff));
    weightedReqStam += reqRawStam * c.weight;
    if (reqRawStam > maxRequiredStamina) maxRequiredStamina = reqRawStam;

    if (availHp >= reqHp) {
      survivedWeight += c.weight;
      if (c.distance > maxSurvivedDistance) maxSurvivedDistance = c.distance;
    } else if (availHp >= reqHp * 0.94) {
      const frac = (availHp - reqHp * 0.94) / (reqHp * 0.06);
      survivedWeight += c.weight * frac;
    }
    totalWeight += c.weight;
  }

  return {
    survivalRate: totalWeight > 0 ? survivedWeight / totalWeight : 1,
    maxSurvivedDistance,
    avgRequiredStamina: Math.round(totalWeight > 0 ? weightedReqStam / totalWeight : 0),
    maxRequiredStamina: Math.round(maxRequiredStamina),
  };
}

export function buildCompactCalibrationBundle(
  rawCalibration: {
    generatedAt?: string;
    skills?: Record<
      string,
      {
        wisdomGated?: boolean;
        contexts?: Record<string, Record<string, { rate?: number }>>;
      }
    >;
  } | null,
  rawSkills: RawSkillRecord[] | null,
): CalibrationBundle {
  const skills: Record<string, CalibratedSkillEntry> = {};
  if (rawCalibration?.skills) {
    for (const [sid, entry] of Object.entries(rawCalibration.skills)) {
      const contexts: CalibratedSkillEntry["contexts"] = {};
      if (entry.contexts) {
        for (const t of TT_TRACKS) {
          const ctxT = entry.contexts[t];
          if (!ctxT) continue;
          const stylesObj: Partial<Record<TtStyle, { rate: number }>> = {};
          for (const st of TT_STYLES) {
            if (typeof ctxT[st]?.rate === "number") {
              stylesObj[st] = { rate: Math.round(ctxT[st].rate * 10000) / 10000 };
            }
          }
          contexts[t] = stylesObj;
        }
      }
      skills[sid] = {
        wisdomGated: entry.wisdomGated !== false,
        contexts,
      };
    }
  }

  const skillMeta: Record<string, CompactSkillMeta> = {};
  if (Array.isArray(rawSkills)) {
    for (const s of rawSkills) {
      const sid = String(s.id);
      const conditions: string[] = [];
      let isRecovery = false;
      let isStaticGreen = false;

      for (const cg of s.condition_groups ?? []) {
        const combined = [cg.precondition, cg.condition].filter(Boolean).join("&");
        if (combined) conditions.push(combined);
        for (const ef of cg.effects ?? []) {
          if (ef.type === 9) isRecovery = true;
        }
        if (
          /weather==|season==|ground_condition==|time==|rotation==|track_id==|is_basis_distance/.test(
            combined,
          )
        ) {
          isStaticGreen = true;
        }
      }

      const iconId =
        typeof s.icon_id === "number"
          ? s.icon_id
          : typeof s.iconid === "number"
            ? s.iconid
            : undefined;
      skillMeta[sid] = {
        rarity: typeof s.rarity === "number" ? s.rarity : 1,
        isRecovery,
        conditions,
        isStaticGreen,
        ...(iconId !== undefined ? { iconId } : {}),
      };
    }
  }

  return {
    generatedAt: rawCalibration?.generatedAt ?? null,
    skills,
    skillMeta,
  };
}

export function emptyCalibrationBundle(): CalibrationBundle {
  return { generatedAt: null, skills: {}, skillMeta: {} };
}

export function uniqueSkillBasePoints(rarity: number, level: number): number {
  const lv = Math.max(1, Math.min(10, Math.round(level || 1)));
  const base = lv === 1 ? 1500 : 1700 + (lv - 2) * 100;
  return base + (rarity >= 3 ? 500 : 0);
}

/**
 * Evaluate raw condition strings from skill metadata, splitting `@` OR-branches
 * cleanly so cross-clause mismatches are never accepted.
 */
export function evaluateConditionFallback(
  meta: CompactSkillMeta | undefined,
  skillName: string,
  track: TtTrack,
  style: TtStyle,
): { rate: number; wisdomGated: boolean; deadReason?: string } {
  const dId = DIST_TYPE_ID[track];
  const sId = STYLE_TYPE_ID[style];
  const gId = GROUND_TYPE_ID[track];

  if (meta && meta.conditions.length > 0) {
    let anyValid = false;
    let bestRate = 0;

    for (const groupCond of meta.conditions) {
      const orBranches = groupCond.split("@");
      for (const branch of orBranches) {
        const distMatches = [...branch.matchAll(/distance_type==(\d+)/g)].map((m) => Number(m[1]));
        if (distMatches.length > 0 && !distMatches.includes(dId)) continue;

        const styleMatches = [...branch.matchAll(/running_style==(\d+)/g)].map((m) => Number(m[1]));
        if (styleMatches.length > 0 && !styleMatches.includes(sId)) continue;

        const groundMatches = [...branch.matchAll(/ground_type==(\d+)/g)].map((m) => Number(m[1]));
        if (groundMatches.length > 0 && !groundMatches.includes(gId)) continue;

        anyValid = true;
        let rate = 0.72;
        if (/track_id==/.test(branch)) {
          rate = 0.12;
        } else if (/ground_condition==|weather==|season==|time==/.test(branch)) {
          rate = 0.25;
        } else if (/order_rate|order<|order>|is_overtake/.test(branch)) {
          rate = 0.68;
        }
        if (rate > bestRate) bestRate = rate;
      }
    }

    if (!anyValid) {
      return {
        rate: 0,
        wisdomGated: !meta.isStaticGreen,
        deadReason: "Distance/style/surface mismatch",
      };
    }
    return { rate: bestRate, wisdomGated: !meta.isStaticGreen };
  }

  // Name-based guard when skillMeta is absent
  const lower = skillName.toLowerCase();
  const distGuards: [string, TtTrack[]][] = [
    ["sprint ", ["sprint"]],
    ["mile ", ["mile", "dirt"]],
    ["medium ", ["medium"]],
    ["long ", ["long"]],
  ];
  for (const [kw, allowed] of distGuards) {
    if (lower.includes(kw) && !allowed.includes(track)) {
      return { rate: 0, wisdomGated: true, deadReason: "Distance mismatch" };
    }
  }

  const styleGuards: [string, TtStyle][] = [
    ["front runner", "front"],
    ["pace chaser", "pace"],
    ["late surger", "late"],
    ["end closer", "end"],
  ];
  for (const [kw, req] of styleGuards) {
    if (lower.includes(kw) && req !== style) {
      return { rate: 0, wisdomGated: true, deadReason: "Style mismatch" };
    }
  }

  if (lower.includes("racecourse")) {
    return { rate: 0.12, wisdomGated: false };
  }
  return { rate: 0.7, wisdomGated: true };
}

function isRecoverySkill(sidStr: string, meta: CompactSkillMeta | undefined): boolean {
  if (meta?.isRecovery) return true;
  const bundled = BUNDLED_SKILLS[sidStr];
  if (!bundled) return false;
  if (bundled.category === "Recovery") return true;
  if (typeof bundled.iconId === "number" && Math.floor(bundled.iconId / 10) === 2002) {
    return true;
  }
  return false;
}

function staminaGreenBonus(skill: Skill, sidStr: string, meta: CompactSkillMeta | undefined): number {
  const iconId = meta?.iconId ?? BUNDLED_SKILLS[sidStr]?.iconId;
  if (iconId === 10021 || iconId === 10022) {
    return skill.name.includes("◎") || iconId === 10022 ? 60 : 40;
  }
  if (iconId === 10024) {
    return -40;
  }
  return 0;
}

function classifySkill(
  skill: Skill,
  meta: CompactSkillMeta | undefined,
): { kind: EvaluatedSkill["kind"]; basePoints: number } {
  const id = skill.id;
  if (id < 200000) return { kind: "unique", basePoints: 2000 };
  if (id >= 900000 && id < 1000000) return { kind: "inherited", basePoints: 500 };
  if (id >= 100000000) return { kind: "evo", basePoints: 1200 };
  if (meta) {
    if (meta.rarity === 2) return { kind: "gold", basePoints: 1200 };
    if (meta.rarity >= 4) return { kind: "evo", basePoints: 1200 };
    return { kind: "white", basePoints: 500 };
  }
  // Fallback to bundled src/data/skills.json (iconId % 10 === 2 => gold; === 4 is negative × debuffs)
  const bundled = BUNDLED_SKILLS[String(id)];
  if (bundled && typeof bundled.iconId === "number" && bundled.iconId > 0) {
    if (bundled.iconId % 10 === 2) return { kind: "gold", basePoints: 1200 };
  }
  return { kind: "white", basePoints: 500 };
}

function isEligible564Gold(skill: EvaluatedSkill, meta: CompactSkillMeta | undefined): boolean {
  if (skill.kind !== "gold" && skill.kind !== "evo") return false;
  const sidStr = String(skill.id);
  const bundled = BUNDLED_SKILLS[sidStr];
  const iconId = meta?.iconId ?? bundled?.iconId;
  if (bundled?.category === "Passive") return false;
  if (typeof iconId === "number" && iconId >= 10000 && iconId < 20000) return false;
  if (iconId === 20062 || skill.id === 200431) return false; // Gate-start passive (Concentration)
  return true;
}

/**
 * Exact expected number of unused eligible gold skills (up to `maxTriggers`)
 * given each gold skill's natural activation probability `p_i`.
 */
function expected564GoldRescues(eligibleProbs: number[], maxTriggers: 1 | 2): number {
  if (eligibleProbs.length === 0) return 0;
  let dp0 = 1;
  let dp1 = 0;
  let dp2Plus = 0;
  for (const rawP of eligibleProbs) {
    const p = Math.max(0, Math.min(1, rawP));
    const miss = 1 - p;
    dp2Plus = dp2Plus + dp1 * miss;
    dp1 = dp1 * p + dp0 * miss;
    dp0 = dp0 * p;
  }
  return maxTriggers === 1 ? 1 - dp0 : dp1 + 2 * dp2Plus;
}

export function evaluateRunnerForSlot(
  veteran: Veteran,
  track: TtTrack,
  style: TtStyle,
  calibration: CalibrationBundle,
  options: { mode?: TtMode; statsWeight?: TtStatsWeight } = {},
): EvaluatedRunner | null {
  const mode = options.mode ?? "expected";
  const statsWeight = options.statsWeight ?? "balanced";
  const a = veteran.aptitudes;

  const surfVal = track === "dirt" ? a.dirt : a.turf;
  const distVal = a[DIST_APT_KEY[track]];
  const styleVal = a[STYLE_APT_KEY[style]];

  if (surfVal < 7 || distVal < 7 || styleVal < 7) return null;

  const wit = Math.max(veteran.wit, 1);
  const witProb = Math.max(0.2, 1 - 90 / wit);
  const witEff = mode === "ceiling" ? Math.min(0.99, witProb + (1 - witProb) * 0.7) : witProb;

  const evaluatedSkills: EvaluatedSkill[] = [];
  const eligible564GoldProbs: number[] = [];
  let inherited564Entry: EvaluatedSkill | null = null;
  let nonUniquePts = 0;
  let activeGoldCount = 0;
  let deadSkillCount = 0;
  let unknownSkillCount = 0;
  const unknownSkillNames: string[] = [];
  let activeGoldRecoveries = 0;
  let activeWhiteRecoveries = 0;
  let totalRecoveryExpected = 0;
  let bonusStamina = 0;
  let hasConcentration = false;
  let hasFocus = false;

  const isSummerGolshi =
    veteran.cardId === 100702 || veteran.skills.some((s) => s.id === 110071);
  const isXmasOguri =
    veteran.cardId === 100602 || veteran.skills.some((s) => s.id === 110061);

  for (const s of veteran.skills) {
    if (s.id < 200000) continue;

    const sidStr = String(s.id);
    const meta = calibration.skillMeta[sidStr];

    if (s.id >= 900000 && s.id < 1000000) {
      const isInherited564 = s.id === 910071;
      const rawRate = isInherited564 ? 1.0 : mode === "ceiling" ? 0.92 : 0.7;
      const effRate = rawRate * witEff;
      const expPts = 500 * effRate;
      nonUniquePts += expPts;

      // Inherited recovery uniques (e.g. U=ma2) count toward recovery & Xmas Oguri threshold
      if (isRecoverySkill(sidStr, meta)) {
        totalRecoveryExpected += effRate;
        if (effRate >= 0.45) activeWhiteRecoveries += effRate;
      }

      const entry: EvaluatedSkill = {
        id: s.id,
        name: s.name,
        level: s.level,
        kind: "inherited",
        basePoints: 500,
        rawRate,
        effectiveRate: effRate,
        expectedPoints: expPts,
        status: "inherited",
      };
      if (isInherited564) inherited564Entry = entry;
      evaluatedSkills.push(entry);
      continue;
    }

    const { kind, basePoints } = classifySkill(s, meta);

    let calEntry = calibration.skills[sidStr];
    if (!calEntry && s.name.includes("◎")) {
      calEntry = calibration.skills[String(s.id + 1)];
    }

    let rawRate = 0;
    let wisdomGated = true;
    let status: SkillEvalStatus = "calibrated";
    let note: string | undefined;

    if (calEntry) {
      rawRate = calEntry.contexts[track]?.[style]?.rate ?? 0;
      wisdomGated = calEntry.wisdomGated;
      if (rawRate <= 0) {
        status = "dead";
        note = "0% activation on this track/style";
      }
    } else {
      const fb = evaluateConditionFallback(meta, s.name, track, style);
      rawRate = fb.rate;
      wisdomGated = fb.wisdomGated;
      if (rawRate <= 0) {
        status = "dead";
        note = fb.deadReason ?? "Distance/style mismatch";
      } else {
        status = "estimated";
        note = "Uncalibrated skill (estimated from conditions)";
        unknownSkillCount += 1;
        unknownSkillNames.push(s.name);
      }
    }

    let effRate = 0;
    if (rawRate > 0) {
      const adjRaw = mode === "ceiling" ? Math.min(1, Math.pow(rawRate, 0.45)) : rawRate;
      effRate = adjRaw * (wisdomGated ? witEff : 1);
    }

    if (status === "dead") {
      deadSkillCount += 1;
    } else if (kind === "gold" || kind === "evo") {
      if (effRate >= 0.15) activeGoldCount += 1;
    }

    if (s.name === "Concentration" && effRate > 0) hasConcentration = true;
    if (s.name === "Focus" && effRate > 0) hasFocus = true;

    if (effRate > 0) {
      bonusStamina += staminaGreenBonus(s, sidStr, meta) * effRate;
    }

    if (isRecoverySkill(sidStr, meta) && effRate > 0) {
      totalRecoveryExpected += effRate;
      if ((kind === "gold" || kind === "evo") && effRate >= 0.45) {
        activeGoldRecoveries += effRate;
      } else if (effRate >= 0.45) {
        activeWhiteRecoveries += effRate;
      }
    }

    const expPts = basePoints * effRate;
    nonUniquePts += expPts;
    const evalSkill: EvaluatedSkill = {
      id: s.id,
      name: s.name,
      level: s.level,
      kind,
      basePoints,
      rawRate,
      effectiveRate: effRate,
      expectedPoints: expPts,
      status,
      note,
    };
    if (isEligible564Gold(evalSkill, meta)) {
      eligible564GoldProbs.push(effRate);
    }
    evaluatedSkills.push(evalSkill);
  }

  if (inherited564Entry) {
    const rescued = expected564GoldRescues(eligible564GoldProbs, 1);
    const extra564 = 1200 * inherited564Entry.effectiveRate * rescued;
    nonUniquePts += extra564;
    inherited564Entry.expectedPoints += extra564;
    inherited564Entry.note =
      eligible564GoldProbs.length > 0
        ? `Includes +${Math.round(extra564)} EV from triggering an unused gold (${Math.round(rescued * 100)}% miss chance across ${eligible564GoldProbs.length} golds)`
        : "No eligible active gold skills for 564 Escapades rescue";
  }

  let uniquePts = 0;
  const ownUnique = veteran.skills.find((s) => s.id < 200000);
  if (ownUnique) {
    const baseU = uniqueSkillBasePoints(veteran.rarity, ownUnique.level);
    let uRate = mode === "ceiling" ? 0.95 : 0.8;
    let uNote: string | undefined;

    if (isXmasOguri) {
      if (totalRecoveryExpected >= 2.5) {
        uRate = mode === "ceiling" ? 0.96 : 0.85;
      } else if (totalRecoveryExpected >= 1.8) {
        uRate = mode === "ceiling" ? 0.7 : 0.35;
        uNote = "Needs 3 recoveries for reliable Festive Miracle";
      } else {
        uRate = 0.05;
        uNote = "Insufficient recoveries (<3) for Festive Miracle";
      }
    } else if (isSummerGolshi) {
      uRate = mode === "ceiling" ? 0.98 : witEff;
    }

    const expU = baseU * uRate;
    const extraGolshi564 = isSummerGolshi
      ? 1200 * uRate * expected564GoldRescues(eligible564GoldProbs, 2)
      : 0;
    if (isSummerGolshi) {
      uNote =
        eligible564GoldProbs.length > 0
          ? `Includes +${Math.round(extraGolshi564)} EV from 564 Escapades extra gold triggers`
          : "No eligible active gold skills for 564 Escapades rescue";
    }
    uniquePts += expU + extraGolshi564;
    evaluatedSkills.unshift({
      id: ownUnique.id,
      name: ownUnique.name,
      level: ownUnique.level,
      kind: "unique",
      basePoints: baseU,
      rawRate: uRate,
      effectiveRate: uRate,
      expectedPoints: expU + extraGolshi564,
      status: "unique",
      note: uNote,
    });
  }

  const skillEv = nonUniquePts + uniquePts;

  let strongStartEv: number;
  if (hasConcentration) {
    strongStartEv = mode === "ceiling" ? 850 : 1000 * (0.2 + 0.3 * witEff);
  } else if (hasFocus) {
    strongStartEv = mode === "ceiling" ? 450 : 1000 * (0.2 + 0.05 * witEff);
  } else {
    strongStartEv = mode === "ceiling" ? 350 : 200;
  }

  const rushProb = Math.pow(6.5 / Math.log10(0.1 * wit + 1), 2) / 100;
  const rushPenaltyEv = mode === "ceiling" ? 0 : -900 * rushProb;

  const survival = computeCourseSurvival({
    track,
    style,
    speed: veteran.speed,
    stamina: Math.max(1, veteran.stamina + bonusStamina),
    guts: veteran.guts,
    activeGoldRecoveries,
    activeWhiteRecoveries,
    extraRecoveryFraction: veteran.charaId === 1032 ? 0.055 : 0,
    groundMod: mode === "ceiling" ? 1.0 : 1.006,
  });
  const lowStamina = mode === "ceiling" ? survival.survivalRate < 0.5 : survival.survivalRate < 0.7;

  let placementEv = 0;
  let top5Prob = 0.72;
  if (statsWeight === "balanced") {
    const spdBench = TT_SPEED_BENCHMARKS[track];
    let combat = (veteran.speed - spdBench) / 100 + (veteran.power - 1050) / 250;
    if (distVal === 8) combat += 0.45;
    if (surfVal === 8) combat += 0.25;
    if (styleVal === 8) combat += 0.15;

    const staShortfall =
      mode === "ceiling"
        ? Math.max(0, 0.5 - survival.survivalRate) * 1.8
        : (1 - survival.survivalRate) * 1.2;
    combat -= staShortfall;

    const sig = 1 / (1 + Math.exp(-0.85 * combat));
    const survBlend =
      mode === "ceiling" ? Math.min(1, survival.survivalRate + 0.08) : survival.survivalRate;

    if (mode === "ceiling") {
      const fullPlaceEv = 6500 + 3500 * sig + 1800 * sig;
      const fullTop5 = Math.min(0.98, 0.55 + 0.43 * sig);
      placementEv = 1500 + (fullPlaceEv - 1500) * survBlend;
      top5Prob = 0.08 + (fullTop5 - 0.08) * survBlend;
    } else {
      const fullPlaceEv = 4200 + 5000 * sig + 1400 * sig;
      const fullTop5 = 0.25 + 0.68 * sig;
      placementEv = 800 + (fullPlaceEv - 800) * survBlend;
      top5Prob = 0.03 + (fullTop5 - 0.03) * survBlend;
    }
  } else {
    placementEv = mode === "ceiling" ? 9000 : 7200;
    top5Prob = 0.75;
  }

  const indivBaseScore = skillEv + strongStartEv + placementEv + rushPenaltyEv;

  return {
    veteran,
    track,
    style,
    surfaceApt: APTITUDE_LETTERS[surfVal] ?? "?",
    distanceApt: APTITUDE_LETTERS[distVal] ?? "?",
    styleApt: APTITUDE_LETTERS[styleVal] ?? "?",
    indivBaseScore,
    skillEv,
    strongStartEv,
    placementEv,
    rushPenaltyEv,
    top5Prob,
    activeGoldCount,
    deadSkillCount,
    unknownSkillCount,
    unknownSkillNames,
    staminaSurvivalRate: survival.survivalRate,
    maxSurvivedDistance: survival.maxSurvivedDistance,
    avgRequiredStamina: survival.avgRequiredStamina,
    lowStamina,
    skills: evaluatedSkills,
  };
}

function buildTrackSummary(
  track: TtTrack,
  runners: TtSlotAssignment[],
  alternatives: EvaluatedRunner[],
  mode: TtMode,
): TtTrackResult {
  const uniqStyles = new Set(runners.map((r) => r.style)).size;
  const goodPositioningEv = uniqStyles * (mode === "ceiling" ? 1900 : 1500);
  const trioProb = runners.reduce((acc, r) => acc * r.top5Prob, 1);
  const teamPlacementEv = runners.length > 0 ? (mode === "ceiling" ? 5000 : 4500) * trioProb : 0;
  const marginEv = runners.length > 0 ? (mode === "ceiling" ? 2400 : 1400) : 0;
  const aceRunner = runners.find((r) => r.isAce) ?? runners[0];
  const aceBonusEv = aceRunner ? 0.1 * aceRunner.indivBaseScore : 0;

  const trackBaseScore =
    runners.reduce((s, r) => s + r.indivBaseScore, 0) +
    goodPositioningEv +
    teamPlacementEv +
    marginEv +
    aceBonusEv;
  const trackRating = runners.reduce((s, r) => s + r.veteran.rankScore, 0);

  return {
    track,
    trackBaseScore,
    trackRating,
    distinctStyles: uniqStyles,
    goodPositioningEv,
    teamPlacementEv,
    aceBonusEv,
    runners,
    alternatives,
  };
}

export function computeOpponentBonus(totalRating: number, oppMargin = 5000): number {
  const ratingK = totalRating / 1000;
  const marginK = Math.max(0, Math.min(50, oppMargin / 1000));
  const denom = Math.max(120, 200 - marginK);
  return ratingK / denom;
}

export function optimizeTeamTrials(
  veterans: Veteran[],
  calibration: CalibrationBundle,
  options: TtOptimizeOptions = {},
): TtTeamResult {
  const mode: TtMode = options.mode ?? "expected";
  const statsWeight: TtStatsWeight = options.statsWeight ?? "balanced";
  const supportBonusPct = options.supportBonusPct ?? 25;
  const oppMargin = options.oppMargin ?? 5000;
  const allowDupStyle = options.allowDupStyle ?? true;
  const excludeSet = new Set(options.excludeVeteranIds ?? []);
  const warnings: string[] = [];

  if (Object.keys(calibration.skills).length === 0) {
    warnings.push("Calibration data unavailable; using bundled skill types + condition heuristics.");
  }

  const vetById = new Map(veterans.map((v) => [v.id, v]));
  const eligibleVets = veterans.filter((v) => !excludeSet.has(v.id));

  // Validate locks upfront and emit clear diagnostics
  const validLocksByTrack = new Map<TtTrack, TtLockSpec[]>();
  const lockedCharaGlobal = new Map<number, TtTrack>();
  for (const lk of options.locks ?? []) {
    const v = vetById.get(lk.veteranId);
    if (!v) {
      warnings.push(`Lock ignored: veteran ID ${lk.veteranId} not found in roster.`);
      continue;
    }
    const prevTrack = lockedCharaGlobal.get(v.charaId);
    if (prevTrack) {
      warnings.push(
        `Lock ignored: ${v.name} (ID ${v.id}) conflicts with another lock for the same character on ${TT_TRACK_LABELS[prevTrack]}.`,
      );
      continue;
    }
    const stylesToCheck = lk.style ? [lk.style] : TT_STYLES;
    const anyValid = stylesToCheck.some(
      (st) => evaluateRunnerForSlot(v, lk.track, st, calibration, { mode, statsWeight }) !== null,
    );
    if (!anyValid) {
      warnings.push(
        `Lock ignored: ${v.name} (ID ${v.id}) has < A aptitude for ${TT_TRACK_LABELS[lk.track]}${lk.style ? ` (${TT_STYLE_LABELS[lk.style]})` : ""}.`,
      );
      continue;
    }
    lockedCharaGlobal.set(v.charaId, lk.track);
    const arr = validLocksByTrack.get(lk.track) ?? [];
    arr.push(lk);
    validLocksByTrack.set(lk.track, arr);
  }

  const trackAllCands: Record<TtTrack, EvaluatedRunner[]> = {
    sprint: [],
    mile: [],
    medium: [],
    long: [],
    dirt: [],
  };

  type SquadEntry = {
    trackBase: number;
    trackRating: number;
    charaIds: Set<number>;
    runners: TtSlotAssignment[];
  };
  const trackSquads: Record<TtTrack, SquadEntry[]> = {
    sprint: [],
    mile: [],
    medium: [],
    long: [],
    dirt: [],
  };

  for (const track of TT_TRACKS) {
    const bestPerCharStyle = new Map<string, EvaluatedRunner>();
    for (const style of TT_STYLES) {
      for (const v of eligibleVets) {
        const ev = evaluateRunnerForSlot(v, track, style, calibration, { mode, statsWeight });
        if (!ev) continue;
        const key = `${v.charaId}:${style}`;
        const prev = bestPerCharStyle.get(key);
        if (!prev || ev.indivBaseScore > prev.indivBaseScore) {
          bestPerCharStyle.set(key, ev);
        }
      }
    }

    // Compact, CPU-safe pool: top 3 per style + top 15 unique characters overall
    // (keeps n <= ~20 so C(n,3) stays fast inside Worker Free Tier CPU limits)
    const trackLocks = validLocksByTrack.get(track) ?? [];
    const lockedIds = new Set(trackLocks.map((l) => l.veteranId));
    const poolMap = new Map<string, EvaluatedRunner>();

    for (const style of TT_STYLES) {
      const styleList = [...bestPerCharStyle.values()]
        .filter((r) => r.style === style)
        .sort((a, b) => b.indivBaseScore - a.indivBaseScore);
      for (const item of styleList.slice(0, 3)) {
        poolMap.set(`${item.veteran.id}:${item.style}`, item);
      }
    }

    const bestOverallByChara = new Map<number, EvaluatedRunner>();
    for (const r of bestPerCharStyle.values()) {
      const prev = bestOverallByChara.get(r.veteran.charaId);
      if (!prev || r.indivBaseScore > prev.indivBaseScore) {
        bestOverallByChara.set(r.veteran.charaId, r);
      }
    }
    for (const item of [...bestOverallByChara.values()]
      .sort((a, b) => b.indivBaseScore - a.indivBaseScore)
      .slice(0, 15)) {
      poolMap.set(`${item.veteran.id}:${item.style}`, item);
    }

    for (const lk of trackLocks) {
      const v = vetById.get(lk.veteranId);
      if (!v) continue;
      const stylesToTry = lk.style ? [lk.style] : TT_STYLES;
      for (const st of stylesToTry) {
        const ev = evaluateRunnerForSlot(v, track, st, calibration, { mode, statsWeight });
        if (ev) poolMap.set(`${ev.veteran.id}:${ev.style}`, ev);
      }
    }

    const pool: EvaluatedRunner[] = [...poolMap.values()];

    // Preserve alternate styles in UI swap alternatives (up to top 20 vet+style entries)
    trackAllCands[track] = [...bestPerCharStyle.values()]
      .sort((a, b) => b.indivBaseScore - a.indivBaseScore)
      .slice(0, 20);

    const squads: SquadEntry[] = [];
    const n = pool.length;
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        if (pool[i].veteran.charaId === pool[j].veteran.charaId) continue;
        for (let k = j + 1; k < n; k++) {
          const c1 = pool[i];
          const c2 = pool[j];
          const c3 = pool[k];
          if (
            c3.veteran.charaId === c1.veteran.charaId ||
            c3.veteran.charaId === c2.veteran.charaId
          ) {
            continue;
          }

          const trio = [c1, c2, c3];
          let locksOk = true;
          for (const lk of trackLocks) {
            const matched = trio.some(
              (c) => c.veteran.id === lk.veteranId && (!lk.style || c.style === lk.style),
            );
            if (!matched) {
              locksOk = false;
              break;
            }
          }
          if (!locksOk) continue;

          const uniqStyles = new Set([c1.style, c2.style, c3.style]).size;
          if (!allowDupStyle && uniqStyles < 3) continue;

          const sorted = [...trio].sort((a, b) => b.indivBaseScore - a.indivBaseScore);
          const assigned: TtSlotAssignment[] = sorted.map((r, idx) => ({
            ...r,
            isAce: idx === 0,
            locked: lockedIds.has(r.veteran.id),
          }));

          const summary = buildTrackSummary(track, assigned, [], mode);
          squads.push({
            trackBase: summary.trackBaseScore,
            trackRating: summary.trackRating,
            charaIds: new Set([c1.veteran.charaId, c2.veteran.charaId, c3.veteran.charaId]),
            runners: assigned,
          });
        }
      }
    }

    squads.sort((a, b) => b.trackBase - a.trackBase || b.trackRating - a.trackRating);
    const seen = new Set<string>();
    const pruned: SquadEntry[] = [];
    const charaAppearance = new Map<number, number>();
    const lockedCharaIds = new Set(
      trackLocks
        .map((l) => vetById.get(l.veteranId)?.charaId)
        .filter((x): x is number => typeof x === "number"),
    );

    for (const sq of squads) {
      const key = [...sq.charaIds].sort((a, b) => a - b).join(",");
      if (seen.has(key)) continue;
      let overused = false;
      for (const cid of sq.charaIds) {
        if (!lockedCharaIds.has(cid) && (charaAppearance.get(cid) ?? 0) >= 4) {
          overused = true;
          break;
        }
      }
      if (overused && pruned.length >= 6) continue;
      seen.add(key);
      pruned.push(sq);
      for (const cid of sq.charaIds) {
        charaAppearance.set(cid, (charaAppearance.get(cid) ?? 0) + 1);
      }
      if (pruned.length >= 24) break;
    }
    trackSquads[track] = pruned;
  }

  const order: TtTrack[] = ["dirt", "sprint", "long", "mile", "medium"];
  const useOppMult = mode !== "skills_only";
  const streakBonus = mode === "ceiling" ? 0.03 : 0.025;
  const supportBonus = Math.max(0, supportBonusPct) / 100;

  let bestTotal = -1;
  let bestChoice: Partial<Record<TtTrack, SquadEntry>> = {};

  function dfs(
    idx: number,
    usedCharaIds: Set<number>,
    sumBase: number,
    sumRating: number,
    current: Partial<Record<TtTrack, SquadEntry>>,
  ) {
    if (idx === order.length) {
      const oppBonus = useOppMult ? computeOpponentBonus(sumRating, oppMargin) : 0;
      const mult = useOppMult ? 1 + oppBonus + supportBonus + streakBonus : 1;
      const total = (sumBase + 10000) * mult;
      if (total > bestTotal) {
        bestTotal = total;
        bestChoice = { ...current };
      }
      return;
    }

    const track = order[idx];
    const candidates = trackSquads[track];
    if (candidates.length === 0) {
      dfs(idx + 1, usedCharaIds, sumBase, sumRating, current);
      return;
    }

    for (const sq of candidates) {
      let conflict = false;
      for (const cid of sq.charaIds) {
        if (usedCharaIds.has(cid)) {
          conflict = true;
          break;
        }
      }
      if (conflict) continue;

      for (const cid of sq.charaIds) usedCharaIds.add(cid);
      current[track] = sq;
      dfs(idx + 1, usedCharaIds, sumBase + sq.trackBase, sumRating + sq.trackRating, current);
      delete current[track];
      for (const cid of sq.charaIds) usedCharaIds.delete(cid);
    }
  }

  dfs(0, new Set(), 0, 0, {});

  if (bestTotal < 0) {
    warnings.push("Tight constraints triggered greedy fallback; some tracks may be incomplete.");
    const used = new Set<number>();
    for (const track of order) {
      const pick = trackSquads[track].find((sq) => {
        for (const cid of sq.charaIds) {
          if (used.has(cid)) return false;
        }
        return true;
      });
      if (pick) {
        bestChoice[track] = pick;
        for (const cid of pick.charaIds) used.add(cid);
      }
    }
  }

  const tracksResult = {} as Record<TtTrack, TtTrackResult>;
  let totalBaseScore = 0;
  let totalRating = 0;
  let runnerCount = 0;
  let distinctStyleCount = 0;
  const unknownNamesSet = new Set<string>();
  let totalUnknownSkills = 0;

  for (const track of TT_TRACKS) {
    const sq = bestChoice[track];
    const runners = sq?.runners ?? [];
    const tr = buildTrackSummary(track, runners, trackAllCands[track], mode);
    tracksResult[track] = tr;
    totalBaseScore += tr.trackBaseScore;
    totalRating += tr.trackRating;
    runnerCount += runners.length;
    distinctStyleCount += tr.distinctStyles;
    for (const r of runners) {
      totalUnknownSkills += r.unknownSkillCount;
      for (const name of r.unknownSkillNames) unknownNamesSet.add(name);
    }
  }

  const oppBonus = useOppMult ? computeOpponentBonus(totalRating, oppMargin) : 0;
  const totalMultiplier = useOppMult ? 1 + oppBonus + supportBonus + streakBonus : 1;
  const estimatedMatchScore = Math.round((totalBaseScore + 10000) * totalMultiplier);

  return {
    mode,
    statsWeight,
    supportBonusPct,
    oppMargin,
    calibrationDate: calibration.generatedAt,
    estimatedMatchScore,
    totalBaseScore: Math.round(totalBaseScore),
    totalRating,
    avgRating: runnerCount > 0 ? Math.round(totalRating / runnerCount) : 0,
    runnerCount,
    opponentBonusPct: Math.round(oppBonus * 1000) / 10,
    totalMultiplier: Math.round(totalMultiplier * 100) / 100,
    distinctStyleCount,
    totalUnknownSkills,
    unknownSkillNames: [...unknownNamesSet].sort(),
    warnings,
    tracks: tracksResult,
  };
}

/**
 * Evaluate any custom 15-Uma (or partial) Team Trials lineup on the exact same scale,
 * emitting explicit warnings for missing IDs, sub-A aptitudes, or duplicate characters.
 */
export function scoreCustomTeamTrials(
  veterans: Veteran[],
  calibration: CalibrationBundle,
  slots: Partial<Record<TtTrack, CustomSlotInput[]>>,
  options: Omit<TtOptimizeOptions, "locks" | "excludeVeteranIds" | "allowDupStyle"> = {},
): TtTeamResult {
  const mode: TtMode = options.mode ?? "expected";
  const statsWeight: TtStatsWeight = options.statsWeight ?? "balanced";
  const supportBonusPct = options.supportBonusPct ?? 25;
  const oppMargin = options.oppMargin ?? 5000;
  const vetById = new Map(veterans.map((v) => [v.id, v]));
  const warnings: string[] = [];

  if (Object.keys(calibration.skills).length === 0) {
    warnings.push("Calibration data unavailable; using bundled skill types + condition heuristics.");
  }

  const seenVetIds = new Map<number, TtTrack>();
  const seenCharaIds = new Map<number, { track: TtTrack; name: string }>();

  const tracksResult = {} as Record<TtTrack, TtTrackResult>;
  let totalBaseScore = 0;
  let totalRating = 0;
  let runnerCount = 0;
  let distinctStyleCount = 0;
  let totalUnknownSkills = 0;
  const unknownNamesSet = new Set<string>();

  for (const track of TT_TRACKS) {
    const inputs = slots[track] ?? [];
    const runners: TtSlotAssignment[] = [];
    for (const inp of inputs) {
      const v = vetById.get(inp.veteranId);
      if (!v) {
        warnings.push(`Veteran ID ${inp.veteranId} on ${TT_TRACK_LABELS[track]} not found in roster.`);
        continue;
      }
      if (seenVetIds.has(v.id)) {
        warnings.push(
          `Duplicate veteran ${v.name} (ID ${v.id}) across ${TT_TRACK_LABELS[seenVetIds.get(v.id)!]} and ${TT_TRACK_LABELS[track]}.`,
        );
      } else {
        seenVetIds.set(v.id, track);
      }
      const prevChara = seenCharaIds.get(v.charaId);
      if (prevChara) {
        warnings.push(
          `Duplicate base character ${v.name} across ${TT_TRACK_LABELS[prevChara.track]} and ${TT_TRACK_LABELS[track]}.`,
        );
      } else {
        seenCharaIds.set(v.charaId, { track, name: v.name });
      }

      const ev = evaluateRunnerForSlot(v, track, inp.style, calibration, { mode, statsWeight });
      if (!ev) {
        warnings.push(
          `${v.name} (ID ${v.id}) skipped on ${TT_TRACK_LABELS[track]} (${TT_STYLE_LABELS[inp.style]}): requires A/S surface, distance, and style aptitude.`,
        );
        continue;
      }
      runners.push({ ...ev, isAce: Boolean(inp.isAce) });
    }
    if (runners.length > 0 && !runners.some((r) => r.isAce)) {
      runners[0].isAce = true;
    }
    const tr = buildTrackSummary(track, runners, [], mode);
    tracksResult[track] = tr;
    totalBaseScore += tr.trackBaseScore;
    totalRating += tr.trackRating;
    runnerCount += runners.length;
    distinctStyleCount += tr.distinctStyles;
    for (const r of runners) {
      totalUnknownSkills += r.unknownSkillCount;
      for (const name of r.unknownSkillNames) unknownNamesSet.add(name);
    }
  }

  const useOppMult = mode !== "skills_only";
  const streakBonus = mode === "ceiling" ? 0.03 : 0.025;
  const supportBonus = Math.max(0, supportBonusPct) / 100;
  const oppBonus = useOppMult ? computeOpponentBonus(totalRating, oppMargin) : 0;
  const totalMultiplier = useOppMult ? 1 + oppBonus + supportBonus + streakBonus : 1;
  const estimatedMatchScore = Math.round((totalBaseScore + 10000) * totalMultiplier);

  return {
    mode,
    statsWeight,
    supportBonusPct,
    oppMargin,
    calibrationDate: calibration.generatedAt,
    estimatedMatchScore,
    totalBaseScore: Math.round(totalBaseScore),
    totalRating,
    avgRating: runnerCount > 0 ? Math.round(totalRating / runnerCount) : 0,
    runnerCount,
    opponentBonusPct: Math.round(oppBonus * 1000) / 10,
    totalMultiplier: Math.round(totalMultiplier * 100) / 100,
    distinctStyleCount,
    totalUnknownSkills,
    unknownSkillNames: [...unknownNamesSet].sort(),
    warnings,
    tracks: tracksResult,
  };
}
