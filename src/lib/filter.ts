import type {
  AffinityContext,
  ExtraFilterState,
  FilterState,
  JoinMode,
  NodeFilter,
  PriorityMode,
  PriorityRule,
  QueryMode,
  SortKey,
  Spark,
  SparkFocus,
  SparkGroup,
  SparkRule,
  SparkSlot,
  SparkType,
  Veteran,
} from "../types";
import { FOCUS_SLOTS, GP1_SLOTS, GP2_SLOTS, MAIN_SLOTS, SORT_KEYS, TREE_SLOTS } from "../types";
import { computeAffinity, type AffinityBreakdown, type AffinityTargetLike } from "./affinity";
import { evaluatePriorities, type PriorityEvaluation } from "./priority";
import { g1SaddleCount } from "./races";
import { ANY_FACTOR } from "./sparks";
import { compileUql, resolveCharacterId, type CompiledUql, type UqlDiagnostic } from "./uql";

function isNormalWhiteSpark(type: number): boolean {
  return type === 4;
}

/** Unique normal-white skills plus cumulative ★ on the given slots (excludes race/scenario). */
export function summarizeWhiteSparks(
  veteran: Veteran,
  slots: SparkSlot[],
): { count: number; stars: number } {
  const names = new Set<string>();
  let stars = 0;
  for (const spark of veteran.sparks) {
    if (!isNormalWhiteSpark(spark.type)) continue;
    if (!slots.includes(spark.slot)) continue;
    names.add(spark.name);
    stars += spark.stars;
  }
  return { count: names.size, stars };
}

export function enrichVeteran(veteran: Veteran): Veteran {
  const all = summarizeWhiteSparks(veteran, TREE_SLOTS);
  const parent = summarizeWhiteSparks(veteran, MAIN_SLOTS);
  return {
    ...veteran,
    whiteCount: all.count,
    whiteStars: all.stars,
    whiteParentCount: parent.count,
    whiteParentStars: parent.stars,
  };
}

export function enrichVeterans(veterans: Veteran[]): Veteran[] {
  return veterans.map(enrichVeteran);
}

export function emptyGroup(): SparkGroup {
  return { id: crypto.randomUUID(), join: "and", sparks: [] };
}

export function emptyNode(): NodeFilter {
  return { join: "and", groups: [emptyGroup()] };
}

export function emptyAffinity(): AffinityContext {
  return {
    targetCharaId: null,
    partnerVeteranId: null,
    partnerCharaId: null,
    excludeSameCharacter: true,
    minAffinity: 0,
  };
}

export function emptyExtras(): ExtraFilterState {
  return {
    minG1Wins: 0,
    minWhiteCount: 0,
    minWhiteStars: 0,
    minBlueStars: 0,
    minPinkStars: 0,
    minRankScore: 0,
    scenarioIds: [],
    includeMainCharaIds: [],
    excludeMainCharaIds: [],
    includeParentCharaIds: [],
    excludeParentCharaIds: [],
    requiredWinSaddles: [],
  };
}

export function emptyFilter(): FilterState {
  return {
    query: "",
    tree: emptyNode(),
    main: emptyNode(),
    gp1: emptyNode(),
    gp2: emptyNode(),
    priorities: [],
    affinity: emptyAffinity(),
    extras: emptyExtras(),
    uql: "",
    mode: "visual",
    sort: "whiteCount",
  };
}

export function newPriorityRule(mode: PriorityMode = "optional", priority?: number): PriorityRule {
  return {
    id: crypto.randomUUID(),
    mode,
    type: 4,
    kind: "",
    minStars: 1,
    priority: priority ?? (mode === "lineage" ? 1 : 0),
  };
}

export function newSparkRule(type: SparkRule["type"]): SparkRule {
  return {
    id: crypto.randomUUID(),
    type,
    kind: "",
    minStars: 1,
  };
}

function sortSparks(sparks: Spark[]): Spark[] {
  return [...sparks].sort((a, b) => a.type - b.type || b.stars - a.stars || a.name.localeCompare(b.name));
}

export function sparkTotal(
  veteran: Veteran,
  type: SparkRule["type"],
  kind: string,
  slots: SparkSlot[],
): number {
  if (kind === ANY_FACTOR) {
    const byName = new Map<string, number>();
    for (const spark of veteran.sparks) {
      if (!slots.includes(spark.slot) || spark.type !== type) continue;
      byName.set(spark.name, (byName.get(spark.name) ?? 0) + spark.stars);
    }
    let best = 0;
    for (const total of byName.values()) best = Math.max(best, total);
    return best;
  }

  let total = 0;
  for (const spark of veteran.sparks) {
    if (slots.includes(spark.slot) && spark.type === type && spark.name === kind) {
      total += spark.stars;
    }
  }
  return total;
}

export function lineageSparks(veteran: Veteran): Spark[] {
  const raw = veteran.sparks.filter((spark) => TREE_SLOTS.includes(spark.slot));
  const summed = new Map<string, Spark>();
  for (const spark of raw) {
    const key = `${spark.type}:${spark.name}`;
    const prev = summed.get(key);
    if (!prev) summed.set(key, { ...spark, stars: spark.stars });
    else summed.set(key, { ...prev, stars: prev.stars + spark.stars });
  }
  return sortSparks([...summed.values()]);
}

export function sparksForFocus(veteran: Veteran, focus: SparkFocus): Spark[] {
  if (focus === "all") return lineageSparks(veteran);
  return sortSparks(veteran.sparks.filter((spark) => FOCUS_SLOTS[focus].includes(spark.slot)));
}

export function parentsOf(veteran: Veteran) {
  return {
    gp1: veteran.family.find((row) => row.slot === "parent1") ?? null,
    gp2: veteran.family.find((row) => row.slot === "parent2") ?? null,
  };
}

function isActiveRule(rule: SparkRule): boolean {
  return Boolean(rule.kind) && rule.minStars > 0;
}

function ruleMatches(veteran: Veteran, rule: SparkRule, slots: SparkSlot[]): boolean {
  return sparkTotal(veteran, rule.type, rule.kind, slots) >= rule.minStars;
}

function groupMatches(veteran: Veteran, group: SparkGroup, slots: SparkSlot[]): boolean {
  const rules = group.sparks.filter(isActiveRule);
  if (rules.length === 0) return true;
  if (group.join === "or") return rules.some((rule) => ruleMatches(veteran, rule, slots));
  return rules.every((rule) => ruleMatches(veteran, rule, slots));
}

function activeGroups(node: NodeFilter): SparkGroup[] {
  return node.groups.filter((group) => group.sparks.some(isActiveRule));
}

function nodeMatches(veteran: Veteran, node: NodeFilter, slots: SparkSlot[]): boolean {
  const groups = activeGroups(node);
  if (groups.length === 0) return true;
  if (node.join === "or") return groups.some((group) => groupMatches(veteran, group, slots));
  return groups.every((group) => groupMatches(veteran, group, slots));
}

function matchesQuery(veteran: Veteran, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  if (veteran.name.toLowerCase().includes(q)) return true;
  if (veteran.title.toLowerCase().includes(q)) return true;
  if (veteran.skills.some((skill) => skill.name.toLowerCase().includes(q))) return true;
  const lineage = veteran.sparks.filter((spark) => TREE_SLOTS.includes(spark.slot));
  if (lineage.some((spark) => spark.name.toLowerCase().includes(q))) return true;
  const parents = parentsOf(veteran);
  if (parents.gp1?.name.toLowerCase().includes(q)) return true;
  if (parents.gp2?.name.toLowerCase().includes(q)) return true;
  return false;
}

export function sumStarsByType(veteran: Veteran, type: SparkType, slots: SparkSlot[] = TREE_SLOTS): number {
  let total = 0;
  for (const spark of veteran.sparks) {
    if (spark.type === type && slots.includes(spark.slot)) {
      total += spark.stars;
    }
  }
  return total;
}

export function resolvePartnerContext(
  veterans: Veteran[],
  affinity?: AffinityContext,
  uqlPartnerCharaId?: number | null,
): AffinityTargetLike | null {
  if (affinity?.partnerVeteranId) {
    const found = veterans.find((v) => v.id === affinity.partnerVeteranId);
    if (found) return found;
  }
  const cid = affinity?.partnerCharaId ?? uqlPartnerCharaId ?? null;
  if (cid) return { charaId: cid };
  return null;
}

function extrasMatch(veteran: Veteran, extras: ExtraFilterState | undefined): boolean {
  if (!extras) return true;
  const g1Wins = veteran.g1WinCount ?? g1SaddleCount(veteran.winSaddleIds) ?? veteran.winSaddleCount;
  if (extras.minG1Wins > 0 && Math.max(g1Wins, veteran.winSaddleCount) < extras.minG1Wins) return false;
  if (extras.minWhiteCount > 0 && veteran.whiteCount < extras.minWhiteCount) return false;
  if (extras.minWhiteStars > 0 && veteran.whiteStars < extras.minWhiteStars) return false;
  if (extras.minBlueStars > 0 && sumStarsByType(veteran, 1) < extras.minBlueStars) return false;
  if (extras.minPinkStars > 0 && sumStarsByType(veteran, 2) < extras.minPinkStars) return false;
  if (extras.minRankScore > 0 && veteran.rankScore < extras.minRankScore) return false;
  if (extras.scenarioIds.length > 0 && (!veteran.scenarioId || !extras.scenarioIds.includes(veteran.scenarioId))) {
    return false;
  }
  if (extras.includeMainCharaIds.length > 0 && !extras.includeMainCharaIds.includes(veteran.charaId)) {
    return false;
  }
  if (extras.excludeMainCharaIds.includes(veteran.charaId)) {
    return false;
  }

  const lineageCharaIds = [
    veteran.charaId,
    veteran.family.find((m) => m.slot === "parent1")?.charaId ?? 0,
    veteran.family.find((m) => m.slot === "parent2")?.charaId ?? 0,
  ];
  if (
    extras.includeParentCharaIds.length > 0 &&
    !extras.includeParentCharaIds.some((id) => lineageCharaIds.includes(id))
  ) {
    return false;
  }
  if (extras.excludeParentCharaIds.some((id) => lineageCharaIds.includes(id))) {
    return false;
  }

  if (extras.requiredWinSaddles.length > 0) {
    const owned = veteran.winSaddleIds ?? [];
    if (!extras.requiredWinSaddles.every((id) => owned.includes(id))) return false;
  }
  return true;
}

export type EvaluatedVeteran = {
  veteran: Veteran;
  affinity: AffinityBreakdown | null;
  priority: PriorityEvaluation;
};

export type RosterEvaluation = {
  rows: EvaluatedVeteran[];
  matchedKeys: Set<string>;
  uqlDiagnostic: UqlDiagnostic | null;
  effectiveTargetCharaId: number | null;
  partner: AffinityTargetLike | null;
};

function compareEvaluated(a: EvaluatedVeteran, b: EvaluatedVeteran, sort: FilterState["sort"]): number {
  switch (sort) {
    case "priorityScore": {
      const pDiff = b.priority.score - a.priority.score;
      if (pDiff !== 0) return pDiff;
      const aDiff = (b.affinity?.total ?? 0) - (a.affinity?.total ?? 0);
      if (aDiff !== 0) return aDiff;
      return b.veteran.whiteStars - a.veteran.whiteStars;
    }
    case "affinity": {
      const aDiff = (b.affinity?.total ?? -1) - (a.affinity?.total ?? -1);
      if (aDiff !== 0) return aDiff;
      return b.priority.score - a.priority.score;
    }
    case "newest":
      return b.veteran.createdAt - a.veteran.createdAt;
    case "oldest":
      return a.veteran.createdAt - b.veteran.createdAt;
    case "whiteCount":
      return summarizeWhiteSparks(b.veteran, TREE_SLOTS).stars - summarizeWhiteSparks(a.veteran, TREE_SLOTS).stars;
    case "whiteParentCount":
      return summarizeWhiteSparks(b.veteran, MAIN_SLOTS).stars - summarizeWhiteSparks(a.veteran, MAIN_SLOTS).stars;
    case "g1":
      return (
        (b.veteran.g1WinCount ?? b.veteran.winSaddleCount) -
        (a.veteran.g1WinCount ?? a.veteran.winSaddleCount)
      );
    case "speed":
      return b.veteran.speed - a.veteran.speed;
    case "stamina":
      return b.veteran.stamina - a.veteran.stamina;
    case "power":
      return b.veteran.power - a.veteran.power;
    case "guts":
      return b.veteran.guts - a.veteran.guts;
    case "wit":
      return b.veteran.wit - a.veteran.wit;
    case "rankScore":
      return b.veteran.rankScore - a.veteran.rankScore;
    default:
      return summarizeWhiteSparks(b.veteran, TREE_SLOTS).stars - summarizeWhiteSparks(a.veteran, TREE_SLOTS).stars;
  }
}

export function evaluateRoster(veterans: Veteran[], filter: FilterState): RosterEvaluation {
  const isUql = filter.mode === "uql" && Boolean(filter.uql?.trim());
  const compiled: CompiledUql | null = isUql ? compileUql(filter.uql ?? "") : null;
  const diag = compiled?.diagnostic ?? null;

  const effectiveTarget = filter.affinity?.targetCharaId ?? diag?.targetCharaId ?? null;
  const excludeSame = filter.affinity?.excludeSameCharacter ?? true;
  const partner = resolvePartnerContext(veterans, filter.affinity, diag?.partnerCharaId ?? null);

  const matchedKeys = new Set<string>();
  if (!isUql) {
    for (const node of [filter.tree, filter.main, filter.gp1, filter.gp2]) {
      if (!node) continue;
      for (const g of node.groups) {
        for (const r of g.sparks) {
          if (r.kind && r.kind !== ANY_FACTOR) matchedKeys.add(`${r.type}:${r.kind}`);
        }
      }
    }
    for (const pr of filter.priorities ?? []) {
      if (pr.kind.trim()) {
        matchedKeys.add(`4:${pr.kind.trim()}`);
        matchedKeys.add(`5:${pr.kind.trim()}`);
        matchedKeys.add(`6:${pr.kind.trim()}`);
      }
    }
  } else if (diag) {
    for (const k of diag.matchedKeys) matchedKeys.add(k);
  }

  const rows: EvaluatedVeteran[] = [];
  for (const veteran of veterans) {
    if (!matchesQuery(veteran, filter.query)) continue;

    let priority: PriorityEvaluation;
    let affinity: AffinityBreakdown | null = effectiveTarget
      ? computeAffinity(effectiveTarget, veteran, partner)
      : null;

    if (isUql && compiled) {
      if (diag?.state === "invalid") continue;
      const res = compiled.evaluate(veteran, effectiveTarget, partner, excludeSame);
      if (!res.matches) continue;
      if (
        effectiveTarget &&
        filter.affinity?.minAffinity &&
        filter.affinity.minAffinity > 0 &&
        (affinity?.total ?? 0) < filter.affinity.minAffinity
      ) {
        continue;
      }
      priority = res.priority;
    } else {
      if (!nodeMatches(veteran, filter.tree, TREE_SLOTS)) continue;
      if (!nodeMatches(veteran, filter.main, MAIN_SLOTS)) continue;
      if (filter.gp1 && !nodeMatches(veteran, filter.gp1, GP1_SLOTS)) continue;
      if (filter.gp2 && !nodeMatches(veteran, filter.gp2, GP2_SLOTS)) continue;
      if (!extrasMatch(veteran, filter.extras)) continue;

      priority = evaluatePriorities(veteran, filter.priorities);
      if (!priority.matchesRequired) continue;

      if (effectiveTarget) {
        if (excludeSame && (affinity?.sameAsTarget || affinity?.sameAsPartner)) continue;
        if (
          filter.affinity?.minAffinity &&
          filter.affinity.minAffinity > 0 &&
          (affinity?.total ?? 0) < filter.affinity.minAffinity
        ) {
          continue;
        }
      } else if (excludeSame && partner?.charaId && veteran.charaId === partner.charaId) {
        continue;
      }
    }

    rows.push({ veteran, affinity, priority });
  }

  const effectiveSort = (isUql && diag?.sortBy) || filter.sort;
  rows.sort((a, b) => {
    const diff = compareEvaluated(a, b, effectiveSort);
    if (diff !== 0) return diff;
    return a.veteran.id - b.veteran.id;
  });

  return {
    rows,
    matchedKeys,
    uqlDiagnostic: diag,
    effectiveTargetCharaId: effectiveTarget,
    partner,
  };
}

export function veteranMatches(veteran: Veteran, filter: FilterState): boolean {
  if (!matchesQuery(veteran, filter.query)) return false;
  if (filter.mode === "uql" && filter.uql?.trim()) {
    const compiled = compileUql(filter.uql);
    if (compiled.diagnostic.state === "invalid") return false;
    return compiled.evaluate(
      veteran,
      filter.affinity?.targetCharaId,
      filter.affinity?.partnerCharaId ? { charaId: filter.affinity.partnerCharaId } : null,
      filter.affinity?.excludeSameCharacter ?? true,
    ).matches;
  }
  if (!nodeMatches(veteran, filter.tree, TREE_SLOTS)) return false;
  if (!nodeMatches(veteran, filter.main, MAIN_SLOTS)) return false;
  if (filter.gp1 && !nodeMatches(veteran, filter.gp1, GP1_SLOTS)) return false;
  if (filter.gp2 && !nodeMatches(veteran, filter.gp2, GP2_SLOTS)) return false;
  if (!extrasMatch(veteran, filter.extras)) return false;
  if (!evaluatePriorities(veteran, filter.priorities).matchesRequired) return false;
  if (filter.affinity?.targetCharaId) {
    const aff = computeAffinity(
      filter.affinity.targetCharaId,
      veteran,
      filter.affinity.partnerCharaId ? { charaId: filter.affinity.partnerCharaId } : null,
    );
    if ((filter.affinity.excludeSameCharacter ?? true) && (aff.sameAsTarget || aff.sameAsPartner)) {
      return false;
    }
    if (filter.affinity.minAffinity > 0 && aff.total < filter.affinity.minAffinity) {
      return false;
    }
  }
  return true;
}

export function applyFilter(veterans: Veteran[], filter: FilterState): Veteran[] {
  return evaluateRoster(veterans, filter).rows.map((row) => row.veteran);
}

export function updateSparkRule(sparks: SparkRule[], id: string, patch: Partial<SparkRule>): SparkRule[] {
  return sparks.map((rule) => (rule.id === id ? { ...rule, ...patch } : rule));
}

export function removeSparkRule(sparks: SparkRule[], id: string): SparkRule[] {
  return sparks.filter((rule) => rule.id !== id);
}

export function updateGroup(node: NodeFilter, id: string, patch: Partial<SparkGroup>): NodeFilter {
  return {
    ...node,
    groups: node.groups.map((group) => (group.id === id ? { ...group, ...patch } : group)),
  };
}

export function addGroup(node: NodeFilter): NodeFilter {
  return { ...node, groups: [...node.groups, emptyGroup()] };
}

export function removeGroup(node: NodeFilter, id: string): NodeFilter {
  const groups = node.groups.filter((group) => group.id !== id);
  return { ...node, groups: groups.length > 0 ? groups : [emptyGroup()] };
}

function describeGroup(group: SparkGroup): string {
  const bits = group.sparks.filter(isActiveRule).map((rule) => `${rule.kind} ${rule.minStars}★`);
  if (bits.length === 0) return "";
  const glue = group.join === "or" ? " OR " : " AND ";
  return bits.length > 1 ? `(${bits.join(glue)})` : bits[0];
}

export function describeNode(node: NodeFilter): string {
  const parts = activeGroups(node).map(describeGroup).filter(Boolean);
  if (parts.length === 0) return "";
  const glue = node.join === "or" ? " OR " : " AND ";
  return parts.join(glue);
}

function asJoin(value: unknown): JoinMode {
  return value === "or" ? "or" : "and";
}

function asRule(raw: unknown): SparkRule | null {
  if (!raw || typeof raw !== "object") return null;
  const rec = raw as Record<string, unknown>;
  const type = rec.type;
  if (type !== 1 && type !== 2 && type !== 3 && type !== 4 && type !== 5 && type !== 6) return null;
  const minStars = typeof rec.minStars === "number" && rec.minStars >= 1 && rec.minStars <= 9 ? rec.minStars : 1;
  return {
    id: typeof rec.id === "string" && rec.id ? rec.id : crypto.randomUUID(),
    type,
    kind: typeof rec.kind === "string" ? rec.kind : "",
    minStars,
  };
}

function asGroup(raw: unknown): SparkGroup {
  if (!raw || typeof raw !== "object") return emptyGroup();
  const rec = raw as Record<string, unknown>;
  const sparks = Array.isArray(rec.sparks)
    ? rec.sparks.map(asRule).filter((row): row is SparkRule => row !== null)
    : [];
  return {
    id: typeof rec.id === "string" && rec.id ? rec.id : crypto.randomUUID(),
    join: asJoin(rec.join),
    sparks,
  };
}

export function normalizeNode(raw: unknown): NodeFilter {
  if (!raw || typeof raw !== "object") return emptyNode();
  const rec = raw as Record<string, unknown>;
  if (Array.isArray(rec.groups) && rec.groups.length > 0) {
    return { join: asJoin(rec.join), groups: rec.groups.map(asGroup) };
  }
  if (Array.isArray(rec.sparks)) {
    const sparks = rec.sparks.map(asRule).filter((row): row is SparkRule => row !== null);
    return { join: "and", groups: [{ id: crypto.randomUUID(), join: "and", sparks }] };
  }
  return emptyNode();
}

function asPriorityRule(raw: unknown): PriorityRule | null {
  if (!raw || typeof raw !== "object") return null;
  const rec = raw as Record<string, unknown>;
  const mode: PriorityMode =
    rec.mode === "lineage" || rec.mode === "optionalMain" ? rec.mode : "optional";
  const type = rec.type;
  const validType: SparkType =
    type === 1 || type === 2 || type === 3 || type === 4 || type === 5 || type === 6 ? type : 4;
  const minStars =
    typeof rec.minStars === "number" && rec.minStars >= 1 && rec.minStars <= 9 ? rec.minStars : 1;
  const priority =
    typeof rec.priority === "number" && Number.isFinite(rec.priority)
      ? Math.max(0, Math.trunc(rec.priority))
      : mode === "lineage"
        ? 1
        : 0;
  return {
    id: typeof rec.id === "string" && rec.id ? rec.id : crypto.randomUUID(),
    mode,
    type: validType,
    kind: typeof rec.kind === "string" ? rec.kind : "",
    minStars,
    maxStars:
      typeof rec.maxStars === "number" && rec.maxStars >= 1 && rec.maxStars <= 9
        ? rec.maxStars
        : undefined,
    priority,
    weight: typeof rec.weight === "number" ? rec.weight : undefined,
    decay: typeof rec.decay === "number" ? rec.decay : undefined,
    base: typeof rec.base === "number" ? rec.base : undefined,
  };
}

function asAffinity(raw: unknown): AffinityContext {
  if (!raw || typeof raw !== "object") return emptyAffinity();
  const rec = raw as Record<string, unknown>;
  return {
    targetCharaId: typeof rec.targetCharaId === "number" ? rec.targetCharaId : null,
    partnerVeteranId: typeof rec.partnerVeteranId === "number" ? rec.partnerVeteranId : null,
    partnerCharaId: typeof rec.partnerCharaId === "number" ? rec.partnerCharaId : null,
    excludeSameCharacter: rec.excludeSameCharacter !== false,
    minAffinity: typeof rec.minAffinity === "number" && rec.minAffinity > 0 ? rec.minAffinity : 0,
  };
}

function numArray(raw: unknown): number[] {
  return Array.isArray(raw) ? raw.filter((x): x is number => typeof x === "number" && Number.isFinite(x)) : [];
}

function posInt(raw: unknown): number {
  return typeof raw === "number" && Number.isFinite(raw) && raw > 0 ? Math.trunc(raw) : 0;
}

function asExtras(raw: unknown): ExtraFilterState {
  if (!raw || typeof raw !== "object") return emptyExtras();
  const rec = raw as Record<string, unknown>;
  return {
    minG1Wins: posInt(rec.minG1Wins),
    minWhiteCount: posInt(rec.minWhiteCount),
    minWhiteStars: posInt(rec.minWhiteStars),
    minBlueStars: posInt(rec.minBlueStars),
    minPinkStars: posInt(rec.minPinkStars),
    minRankScore: posInt(rec.minRankScore),
    scenarioIds: numArray(rec.scenarioIds),
    includeMainCharaIds: numArray(rec.includeMainCharaIds),
    excludeMainCharaIds: numArray(rec.excludeMainCharaIds),
    includeParentCharaIds: numArray(rec.includeParentCharaIds),
    excludeParentCharaIds: numArray(rec.excludeParentCharaIds),
    requiredWinSaddles: numArray(rec.requiredWinSaddles),
  };
}

export function normalizeFilter(raw: unknown): FilterState | null {
  if (!raw || typeof raw !== "object") return null;
  const rec = raw as Record<string, unknown>;
  const sort: SortKey = SORT_KEYS.includes(rec.sort as SortKey) ? (rec.sort as SortKey) : "whiteCount";
  const mode: QueryMode = rec.mode === "uql" ? "uql" : "visual";
  return {
    query: typeof rec.query === "string" ? rec.query : "",
    sort,
    tree: normalizeNode(rec.tree),
    main: normalizeNode(rec.main),
    gp1: rec.gp1 ? normalizeNode(rec.gp1) : emptyNode(),
    gp2: rec.gp2 ? normalizeNode(rec.gp2) : emptyNode(),
    priorities: Array.isArray(rec.priorities)
      ? rec.priorities.map(asPriorityRule).filter((row): row is PriorityRule => row !== null)
      : [],
    affinity: asAffinity(rec.affinity),
    extras: asExtras(rec.extras),
    uql: typeof rec.uql === "string" ? rec.uql : "",
    mode,
  };
}

export { resolveCharacterId };

export function cloneFilter(filter: FilterState): FilterState {
  return normalizeFilter(JSON.parse(JSON.stringify(filter))) ?? emptyFilter();
}
