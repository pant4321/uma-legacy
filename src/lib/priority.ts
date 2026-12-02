import {
  MAIN_SLOTS,
  TREE_SLOTS,
  type PriorityRule,
  type SparkSlot,
  type Veteran,
} from "../types";

export type PriorityTierHit = {
  priority: number;
  matchedCount: number;
  totalCount: number;
  matchedKinds: string[];
};

export type PriorityEvaluation = {
  matchesRequired: boolean;
  score: number;
  optionalMatched: number;
  optionalTotal: number;
  optionalMainMatched: number;
  optionalMainTotal: number;
  lineageMatched: number;
  lineageTotal: number;
  totalMatchedStars: number;
  matchedKeys: Set<string>;
  tiers: PriorityTierHit[];
};

const PRIORITY_DECAY_DEFAULT = 0.5;
const PRIORITY_BASE_DEFAULT = 1;

function slotDecay(slot: SparkSlot, base: number, decay: number): number {
  if (slot === "self") return base;
  return base * decay;
}

function tierWeight(priority: number): number {
  const clamped = Math.max(0, Math.min(6, Math.trunc(priority)));
  return Math.pow(4, Math.max(0, 4 - clamped));
}

function normalizeFactorName(name: string): string {
  return name.trim().toLowerCase();
}

function collectRuleStats(
  veteran: Veteran,
  rule: PriorityRule,
  slots: SparkSlot[],
): {
  totalStars: number;
  mainStars: number;
  occurrences: number;
  weightedStars: number;
  matchedKeys: string[];
} {
  const target = normalizeFactorName(rule.kind);
  const maxStars = rule.maxStars ?? 9;
  const base = rule.base ?? PRIORITY_BASE_DEFAULT;
  const decay = rule.decay ?? PRIORITY_DECAY_DEFAULT;
  let totalStars = 0;
  let mainStars = 0;
  let weightedStars = 0;
  const matchedSlots = new Set<SparkSlot>();
  const keys = new Set<string>();

  for (const spark of veteran.sparks) {
    if (!slots.includes(spark.slot)) continue;
    const isWhiteLike = spark.type === 4 || spark.type === 5 || spark.type === 6;
    if (!isWhiteLike && spark.type !== rule.type) continue;
    if (rule.type > 0 && isWhiteLike && spark.type !== rule.type && rule.type !== 4) {
      // Allow type 4 rule rules created from UQL without exact sub-type to match any white (skill/race/scenario)
      continue;
    }
    if (normalizeFactorName(spark.name) !== target) continue;
    totalStars += spark.stars;
    if (spark.slot === "self") mainStars = Math.max(mainStars, spark.stars);
    weightedStars += spark.stars * slotDecay(spark.slot, base, decay);
    matchedSlots.add(spark.slot);
    keys.add(`${spark.type}:${spark.name}`);
  }

  if (totalStars < rule.minStars || totalStars > maxStars) {
    return {
      totalStars: 0,
      mainStars: 0,
      occurrences: 0,
      weightedStars: 0,
      matchedKeys: [],
    };
  }

  return {
    totalStars,
    mainStars,
    occurrences: matchedSlots.size,
    weightedStars,
    matchedKeys: [...keys],
  };
}

/**
 * Evaluate optional/preferred white and lineage white priority rules against a veteran.
 * - `optional` and `optionalMain` require at least 1 match if rules exist in that mode.
 * - `lineage` never excludes veterans; it purely adds depth/stack-weighted ranking score.
 */
export function evaluatePriorities(
  veteran: Veteran,
  rules: PriorityRule[] | undefined,
): PriorityEvaluation {
  const active = (rules ?? []).filter((r) => r.kind.trim().length > 0);
  if (active.length === 0) {
    return {
      matchesRequired: true,
      score: 0,
      optionalMatched: 0,
      optionalTotal: 0,
      optionalMainMatched: 0,
      optionalMainTotal: 0,
      lineageMatched: 0,
      lineageTotal: 0,
      totalMatchedStars: 0,
      matchedKeys: new Set(),
      tiers: [],
    };
  }

  const matchedKeys = new Set<string>();
  const tierMap = new Map<number, PriorityTierHit>();
  let optionalTotal = 0;
  let optionalMatched = 0;
  let optionalMainTotal = 0;
  let optionalMainMatched = 0;
  let lineageTotal = 0;
  let lineageMatched = 0;
  let totalMatchedStars = 0;
  let score = 0;

  for (const rule of active) {
    const slots = rule.mode === "optionalMain" ? MAIN_SLOTS : TREE_SLOTS;
    const stats = collectRuleStats(veteran, rule, slots);
    const hit = stats.totalStars > 0;

    if (rule.mode === "optional") optionalTotal++;
    else if (rule.mode === "optionalMain") optionalMainTotal++;
    else lineageTotal++;

    const tier = tierMap.get(rule.priority) ?? {
      priority: rule.priority,
      matchedCount: 0,
      totalCount: 0,
      matchedKinds: [],
    };
    tier.totalCount++;

    if (hit) {
      if (rule.mode === "optional") optionalMatched++;
      else if (rule.mode === "optionalMain") optionalMainMatched++;
      else lineageMatched++;

      totalMatchedStars += stats.totalStars;
      for (const k of stats.matchedKeys) matchedKeys.add(k);

      tier.matchedCount++;
      if (!tier.matchedKinds.includes(rule.kind)) {
        tier.matchedKinds.push(rule.kind);
      }

      const mult = tierWeight(rule.priority) * (rule.weight ?? 1);
      if (rule.mode === "lineage") {
        score += mult * (6 + stats.weightedStars * 4 + stats.occurrences * 2);
      } else {
        score +=
          mult *
          (10 + stats.totalStars * 2 + (stats.mainStars > 0 ? 4 : 0) + stats.occurrences * 1.5);
      }
    }

    tierMap.set(rule.priority, tier);
  }

  const optionalOk = optionalTotal === 0 || optionalMatched > 0;
  const optionalMainOk = optionalMainTotal === 0 || optionalMainMatched > 0;

  return {
    matchesRequired: optionalOk && optionalMainOk,
    score: Math.round(score * 10) / 10,
    optionalMatched,
    optionalTotal,
    optionalMainMatched,
    optionalMainTotal,
    lineageMatched,
    lineageTotal,
    totalMatchedStars,
    matchedKeys,
    tiers: [...tierMap.values()].sort((a, b) => a.priority - b.priority),
  };
}
