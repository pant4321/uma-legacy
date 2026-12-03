import type { FilterState, SortKey, Spark, SparkType, Veteran } from "../types";
import { TREE_SLOTS } from "../types";
import { emptyFilter, enrichVeteran, evaluateRoster, type EvaluatedVeteran } from "./filter";
import { findBestPairs, type PairRecommendation } from "./pairs";
import { ParseError, parseDump } from "./parseDump";
import { resolveCharacterId } from "./uql";

export const DEFAULT_UI_BASE_URL = "https://pant4321.github.io/uma-legacy/";

export type RosterEnvelope = {
  updatedAt?: string;
  count?: number;
  veterans: Veteran[];
};

function isParsedVeteran(value: unknown): value is Veteran {
  if (!value || typeof value !== "object") return false;
  const rec = value as Record<string, unknown>;
  return (
    typeof rec.cardId === "number" &&
    typeof rec.charaId === "number" &&
    Array.isArray(rec.sparks) &&
    Array.isArray(rec.family)
  );
}

/**
 * Parse either a raw UmaExtractor dump or a pre-parsed `Veteran[]` / `{ veterans }` payload.
 */
export function parseRosterPayload(data: unknown): Veteran[] {
  const list =
    data && typeof data === "object" && !Array.isArray(data) && Array.isArray((data as RosterEnvelope).veterans)
      ? (data as RosterEnvelope).veterans
      : data;

  if (Array.isArray(list) && list.length > 0 && isParsedVeteran(list[0])) {
    const out: Veteran[] = [];
    for (const item of list) {
      if (!isParsedVeteran(item)) {
        throw new ParseError("Invalid pre-parsed veteran entry in payload.");
      }
      out.push(
        enrichVeteran({
          ...item,
          winSaddleIds: item.winSaddleIds ?? [],
        }),
      );
    }
    return out;
  }

  return parseDump(data);
}

/**
 * Strip duplicate `family[].sparks` arrays (already present on `veteran.sparks`) to shrink sync payloads.
 */
export function compactVeteransForSync(veterans: Veteran[]): Veteran[] {
  return veterans.map((v) => ({
    ...v,
    family: v.family.map((m) => ({
      ...m,
      sparks: [],
    })),
  }));
}

/**
 * Parse JSON text containing either a raw UmaExtractor dump or a pre-parsed roster payload.
 */
export function parseRosterText(text: string): Veteran[] {
  const trimmed = text.trim();
  if (!trimmed) throw new ParseError("Paste or drop a UmaExtractor JSON dump.");
  let data: unknown;
  try {
    data = JSON.parse(trimmed);
  } catch {
    throw new ParseError("That file is not valid JSON.");
  }
  return parseRosterPayload(data);
}

function summarizeSparks(sparks: Spark[], slotFilter: "main" | "tree", type?: SparkType) {
  const counts = new Map<string, { name: string; type: SparkType; stars: number }>();
  for (const s of sparks) {
    if (slotFilter === "main" && s.slot !== "self") continue;
    if (slotFilter === "tree" && !TREE_SLOTS.includes(s.slot)) continue;
    if (type !== undefined && s.type !== type) continue;
    const key = `${s.type}:${s.name}`;
    const prev = counts.get(key);
    if (prev) prev.stars += s.stars;
    else counts.set(key, { name: s.name, type: s.type, stars: s.stars });
  }
  return [...counts.values()].sort((a, b) => b.stars - a.stars || a.name.localeCompare(b.name));
}

export type ApiVeteranSummary = {
  id: number;
  name: string;
  title: string;
  charaId: number;
  rankScore: number;
  affinity: number | null;
  grade: string | null;
  priorityScore: number;
  tiers: { priority: number; matchedCount: number; totalCount: number; matchedKinds: string[] }[];
  g1Wins: number;
  createdText: string;
  parents: { slot: "parent1" | "parent2"; name: string; title: string }[];
  mainBlues: { name: string; stars: number }[];
  mainPinks: { name: string; stars: number }[];
  treeBlues: { name: string; stars: number }[];
  treePinks: { name: string; stars: number }[];
  treeGreens: { name: string; stars: number }[];
  treeWhites: { name: string; stars: number }[];
  whiteCount: number;
  whiteStars: number;
};

/** Format an evaluated veteran row into a compact summary for API/agent consumption. */
export function summarizeVeteranForApi(row: EvaluatedVeteran): ApiVeteranSummary {
  const v = row.veteran;
  const pick = (slot: "main" | "tree", type: SparkType) =>
    summarizeSparks(v.sparks, slot, type).map(({ name, stars }) => ({ name, stars }));

  return {
    id: v.id,
    name: v.name,
    title: v.title,
    charaId: v.charaId,
    rankScore: v.rankScore,
    affinity: row.affinity?.total ?? null,
    grade: row.affinity?.grade ?? null,
    priorityScore: row.priority.score,
    tiers: row.priority.tiers,
    g1Wins: v.g1WinCount ?? v.winSaddleCount,
    createdText: v.createdText,
    parents: v.family
      .filter((m): m is typeof m & { slot: "parent1" | "parent2" } => m.slot === "parent1" || m.slot === "parent2")
      .map((m) => ({ slot: m.slot, name: m.name, title: m.title })),
    mainBlues: pick("main", 1),
    mainPinks: pick("main", 2),
    treeBlues: pick("tree", 1),
    treePinks: pick("tree", 2),
    treeGreens: pick("tree", 3),
    treeWhites: pick("tree", 4),
    whiteCount: v.whiteCount,
    whiteStars: v.whiteStars,
  };
}

/** Build a shareable `uma-legacy` link that reproduces the given query in the UI. */
export function buildUmaLegacyUrl(opts: {
  uiBaseUrl?: string;
  dataUrl?: string;
  uql?: string;
  target?: string | number | null;
  q?: string;
}): string {
  const url = new URL(opts.uiBaseUrl || DEFAULT_UI_BASE_URL);
  if (opts.dataUrl) url.searchParams.set("data", opts.dataUrl);
  if (opts.uql?.trim()) url.searchParams.set("uql", opts.uql.trim());
  if (opts.target !== undefined && opts.target !== null && String(opts.target).trim()) {
    url.searchParams.set("target", String(opts.target).trim());
  }
  if (opts.q?.trim()) url.searchParams.set("q", opts.q.trim());
  return url.toString();
}

function clampInt(raw: number | undefined, fallback: number, min: number, max: number): number {
  if (raw === undefined || !Number.isFinite(raw)) return fallback;
  return Math.max(min, Math.min(max, Math.trunc(raw)));
}

export type VeteranQueryOptions = {
  uql?: string;
  target?: string | number;
  limit?: number;
  minAffinity?: number;
  sort?: SortKey;
  q?: string;
};

/** Run a single-parent UQL / filter query against a roster. */
export function runVeteranQuery(veterans: Veteran[], opts: VeteranQueryOptions = {}) {
  const filter: FilterState = emptyFilter();
  const uql = (opts.uql ?? "").trim().slice(0, 2000);
  if (uql) {
    filter.mode = "uql";
    filter.uql = uql;
    filter.sort = opts.sort ?? "priorityScore";
  } else if (opts.sort) {
    filter.sort = opts.sort;
  }
  if (opts.q?.trim()) filter.query = opts.q.trim().slice(0, 200);
  if (opts.target !== undefined && String(opts.target).trim()) {
    filter.affinity!.targetCharaId = resolveCharacterId(opts.target);
  }
  if (opts.minAffinity !== undefined && Number.isFinite(opts.minAffinity) && opts.minAffinity > 0) {
    filter.affinity!.minAffinity = opts.minAffinity;
  }

  const limit = clampInt(opts.limit, 15, 1, 50);
  const evalRes = evaluateRoster(veterans, filter);
  return {
    totalRoster: veterans.length,
    totalMatches: evalRes.rows.length,
    effectiveTargetCharaId: evalRes.effectiveTargetCharaId,
    diagnostic: evalRes.uqlDiagnostic,
    results: evalRes.rows.slice(0, limit).map(summarizeVeteranForApi),
  };
}

export type PairQueryOptions = {
  target: string | number;
  uql?: string;
  limit?: number;
  minAffinity?: number;
  fixedPartnerId?: number;
};

function summarizePairForApi(p: PairRecommendation) {
  return {
    p1: {
      id: p.p1.id,
      name: p.p1.name,
      title: p.p1.title,
      rankScore: p.p1.rankScore,
      g1Wins: p.p1.g1WinCount ?? p.p1.winSaddleCount,
      createdText: p.p1.createdText,
    },
    p2: {
      id: p.p2.id,
      name: p.p2.name,
      title: p.p2.title,
      rankScore: p.p2.rankScore,
      g1Wins: p.p2.g1WinCount ?? p.p2.winSaddleCount,
      createdText: p.p2.createdText,
    },
    affinity: p.affinity.total,
    grade: p.affinity.grade,
    combinedScore: p.combinedScore,
    blueSummary: p.blueSummary,
    pinkSummary: p.pinkSummary,
    whiteCount: p.whiteCount,
    whiteStars: p.whiteStars,
    matchedPriorities: p.matchedPriorities,
  };
}

/** Run a 2-parent pair recommendation query against a roster. */
export function runPairQuery(veterans: Veteran[], opts: PairQueryOptions) {
  const targetCharaId = resolveCharacterId(opts.target) ?? 0;
  const uql = (opts.uql ?? "").trim().slice(0, 2000);
  const filter: FilterState | undefined = uql
    ? { ...emptyFilter(), mode: "uql", uql }
    : undefined;
  const fixedPartner =
    opts.fixedPartnerId !== undefined
      ? veterans.find((v) => v.id === opts.fixedPartnerId) ?? null
      : null;
  const limit = clampInt(opts.limit, 10, 1, 30);

  const pairs = findBestPairs({
    targetCharaId,
    veterans,
    filter,
    fixedPartner,
    minAffinity: opts.minAffinity ?? 0,
    limit,
  });

  return {
    totalRoster: veterans.length,
    targetCharaId,
    totalPairs: pairs.length,
    results: pairs.map(summarizePairForApi),
  };
}
