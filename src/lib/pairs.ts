import { TREE_SLOTS, type FilterState, type PriorityRule, type SparkType, type Veteran } from "../types";
import { computeAffinity, type AffinityBreakdown } from "./affinity";
import { applyFilter, emptyFilter } from "./filter";
import { pairInheritChance } from "./inherit";
import { compileUql } from "./uql";

export type PairPriorityHit = {
  kind: string;
  priority: number;
  totalStars: number;
  inheritPct: number;
};

export type PairRecommendation = {
  p1: Veteran;
  p2: Veteran;
  affinity: AffinityBreakdown;
  combinedScore: number;
  blueSummary: { name: string; stars: number }[];
  pinkSummary: { name: string; stars: number }[];
  whiteCount: number;
  whiteStars: number;
  matchedPriorities: PairPriorityHit[];
};

function slotStarsByName(
  veteran: Veteran,
  nameLower: string,
  allowedTypes?: SparkType[],
): { self: number; gp1: number; gp2: number } {
  let self = 0;
  let gp1 = 0;
  let gp2 = 0;
  for (const s of veteran.sparks) {
    if (!TREE_SLOTS.includes(s.slot)) continue;
    if (allowedTypes && !allowedTypes.includes(s.type)) continue;
    if (s.name.toLowerCase() !== nameLower) continue;
    if (s.slot === "self") self = Math.max(self, s.stars);
    else if (s.slot === "parent1") gp1 = Math.max(gp1, s.stars);
    else if (s.slot === "parent2") gp2 = Math.max(gp2, s.stars);
  }
  return { self, gp1, gp2 };
}

function summarizeTypeAcrossPair(p1: Veteran, p2: Veteran, type: SparkType): { name: string; stars: number }[] {
  const totals = new Map<string, number>();
  for (const v of [p1, p2]) {
    for (const s of v.sparks) {
      if (s.type !== type || !TREE_SLOTS.includes(s.slot)) continue;
      totals.set(s.name, (totals.get(s.name) ?? 0) + s.stars);
    }
  }
  return [...totals.entries()]
    .map(([name, stars]) => ({ name, stars }))
    .sort((a, b) => b.stars - a.stars || a.name.localeCompare(b.name));
}

/** Score a 2-parent pair `(p1, p2)` for `targetCharaId`. */
export function evaluatePair(
  targetCharaId: number,
  p1: Veteran,
  p2: Veteran,
  priorities: PriorityRule[] = [],
): PairRecommendation {
  const affinity = computeAffinity(targetCharaId, p1, p2);
  const blueSummary = summarizeTypeAcrossPair(p1, p2, 1);
  const pinkSummary = summarizeTypeAcrossPair(p1, p2, 2);

  const whiteNames = new Set<string>();
  let whiteStars = 0;
  for (const v of [p1, p2]) {
    for (const s of v.sparks) {
      if (s.type === 4 && TREE_SLOTS.includes(s.slot)) {
        whiteNames.add(s.name);
        whiteStars += s.stars;
      }
    }
  }

  const matchedPriorities: PairPriorityHit[] = [];
  let prioScore = 0;
  const active = priorities.filter((r) => r.kind.trim().length > 0);
  const seenKinds = new Set<string>();

  for (const rule of active) {
    const key = rule.kind.trim().toLowerCase();
    if (seenKinds.has(key)) continue;
    seenKinds.add(key);

    const a = slotStarsByName(p1, key, [4, 5, 6]);
    const b = slotStarsByName(p2, key, [4, 5, 6]);
    const totalStars = a.self + a.gp1 + a.gp2 + b.self + b.gp1 + b.gp2;
    if (totalStars <= 0) continue;

    const pct = pairInheritChance(
      4,
      a.self,
      a.gp1,
      a.gp2,
      b.self,
      b.gp1,
      b.gp2,
      affinity.total,
    );
    const tierWeight = Math.pow(4, Math.max(0, 4 - Math.min(4, rule.priority)));
    const copies =
      (a.self > 0 ? 1 : 0) +
      (a.gp1 > 0 ? 1 : 0) +
      (a.gp2 > 0 ? 1 : 0) +
      (b.self > 0 ? 1 : 0) +
      (b.gp1 > 0 ? 1 : 0) +
      (b.gp2 > 0 ? 1 : 0);

    prioScore += tierWeight * (10 + totalStars * 2 + copies * 2 + pct * 0.25);
    matchedPriorities.push({
      kind: rule.kind,
      priority: rule.priority,
      totalStars,
      inheritPct: pct,
    });
  }

  matchedPriorities.sort((a, b) => a.priority - b.priority || b.totalStars - a.totalStars);

  // Combined score balances Priority hits, Affinity tier bonus, White depth, and Blue/Pink stars
  const affinityBonus = affinity.total >= 151 ? 80 + affinity.total * 0.35 : affinity.total * 0.35;
  const combinedScore = Math.round(
    (prioScore + affinityBonus + whiteNames.size * 2.5 + whiteStars * 0.8) * 10,
  ) / 10;

  return {
    p1,
    p2,
    affinity,
    combinedScore,
    blueSummary,
    pinkSummary,
    whiteCount: whiteNames.size,
    whiteStars,
    matchedPriorities,
  };
}

export type FindPairsOptions = {
  targetCharaId: number;
  veterans: Veteran[];
  filter?: FilterState;
  fixedPartner?: Veteran | null;
  minAffinity?: number;
  limit?: number;
  priorities?: PriorityRule[];
};

export function findBestPairs({
  targetCharaId,
  veterans,
  filter,
  fixedPartner = null,
  minAffinity = 0,
  limit = 20,
  priorities,
}: FindPairsOptions): PairRecommendation[] {
  const effectiveFilter = filter ?? emptyFilter();
  const isUql = effectiveFilter.mode === "uql" && Boolean(effectiveFilter.uql?.trim());
  const compiled = isUql ? compileUql(effectiveFilter.uql ?? "") : null;
  const effectivePriorities =
    priorities ?? (isUql ? compiled?.diagnostic.priorities ?? [] : effectiveFilter.priorities ?? []);

  // Candidate pool: either matching the active filter or all eligible characters
  const filteredPool = filter ? applyFilter(veterans, effectiveFilter) : veterans;
  const basePool = (filteredPool.length > 0 ? filteredPool : veterans).filter(
    (v) => !targetCharaId || v.charaId !== targetCharaId,
  );

  // Cap pair search size smoothly for instant UI responsiveness
  const cap = basePool.slice(0, 80);
  const results: PairRecommendation[] = [];

  if (fixedPartner) {
    for (const candidate of cap) {
      if (candidate.id === fixedPartner.id || candidate.charaId === fixedPartner.charaId) continue;
      const rec = evaluatePair(targetCharaId, fixedPartner, candidate, effectivePriorities);
      if (minAffinity > 0 && rec.affinity.total < minAffinity) continue;
      results.push(rec);
    }
  } else {
    for (let i = 0; i < cap.length; i++) {
      for (let j = i + 1; j < cap.length; j++) {
        const a = cap[i];
        const b = cap[j];
        if (a.charaId === b.charaId) continue;
        const rec = evaluatePair(targetCharaId, a, b, effectivePriorities);
        if (minAffinity > 0 && rec.affinity.total < minAffinity) continue;
        results.push(rec);
      }
    }
  }

  results.sort((a, b) => b.combinedScore - a.combinedScore || b.affinity.total - a.affinity.total);
  return results.slice(0, limit);
}
