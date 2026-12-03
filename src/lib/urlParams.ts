import type { FilterState, SortKey } from "../types";
import { emptyFilter } from "./filter";
import { resolveCharacterId } from "./uql";

const SAVED_DATA_URL_KEY = "uma-legacy:data-url";

const ALLOWED_SORTS = new Set<SortKey>([
  "priorityScore",
  "affinity",
  "rankScore",
  "newest",
  "oldest",
  "whiteCount",
  "whiteParentCount",
  "g1",
  "speed",
  "stamina",
  "power",
  "guts",
  "wit",
]);

export type AppUrlParams = {
  dataUrl: string | null;
  uql: string | null;
  target: string | null;
  q: string | null;
  sort: SortKey | null;
};

/** Validate that a remote roster URL uses HTTP(S). */
export function sanitizeRemoteDataUrl(raw: string | null | undefined): string | null {
  const trimmed = raw?.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

/** Extract recognized query parameters from `window.location.search`. */
export function parseAppUrlParams(search: string): AppUrlParams {
  const params = new URLSearchParams(search);
  const sortRaw = params.get("sort")?.trim() as SortKey | undefined;
  return {
    dataUrl: sanitizeRemoteDataUrl(params.get("data")),
    uql: params.get("uql")?.trim() || null,
    target: params.get("target")?.trim() || null,
    q: params.get("q")?.trim() || null,
    sort: sortRaw && ALLOWED_SORTS.has(sortRaw) ? sortRaw : null,
  };
}

/** Build an initial `FilterState` applying any URL query parameters. */
export function buildFilterFromUrlParams(
  params: AppUrlParams,
  base: FilterState = emptyFilter(),
): FilterState {
  const next: FilterState = {
    ...base,
    affinity: { ...(base.affinity ?? emptyFilter().affinity!) },
  };
  if (params.uql) {
    next.mode = "uql";
    next.uql = params.uql;
    next.sort = params.sort ?? "priorityScore";
  } else if (params.sort) {
    next.sort = params.sort;
  }
  if (params.q) {
    next.query = params.q;
  }
  if (params.target) {
    const charaId = resolveCharacterId(params.target);
    if (charaId !== null) {
      next.affinity!.targetCharaId = charaId;
    }
  }
  return next;
}

export function loadSavedDataUrl(): string | null {
  try {
    return sanitizeRemoteDataUrl(window.localStorage.getItem(SAVED_DATA_URL_KEY));
  } catch {
    return null;
  }
}

export function saveDataUrl(url: string): void {
  const safe = sanitizeRemoteDataUrl(url);
  if (!safe) return;
  try {
    window.localStorage.setItem(SAVED_DATA_URL_KEY, safe);
  } catch {
    // Ignore storage errors in restricted contexts.
  }
}

export function clearSavedDataUrl(): void {
  try {
    window.localStorage.removeItem(SAVED_DATA_URL_KEY);
  } catch {
    // Ignore storage errors in restricted contexts.
  }
}
