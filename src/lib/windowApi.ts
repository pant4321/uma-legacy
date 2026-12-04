import type { FilterState, Veteran } from "../types";
import { emptyFilter, evaluateRoster } from "./filter";
import { findBestPairs, type FindPairsOptions } from "./pairs";
import { parseDumpText } from "./parseDump";
import {
  emptyCalibrationBundle,
  optimizeTeamTrials,
  scoreCustomTeamTrials,
  type CalibrationBundle,
  type CustomSlotInput,
  type TtOptimizeOptions,
  type TtTeamResult,
  type TtTrack,
} from "./teamTrials";
import { compileUql, resolveCharacterId } from "./uql";

export type UmaLegacyWindowApi = {
  getVeterans: () => Veteran[];
  getFilter: () => FilterState;
  setFilter: (next: FilterState) => void;
  resetFilter: () => void;
  query: (uql: string, opts?: { applyToUi?: boolean; target?: string | number }) => {
    totalMatches: number;
    diagnostic: ReturnType<typeof compileUql>["diagnostic"];
    results: {
      id: number;
      name: string;
      rankScore: number;
      affinity: number | null;
      priorityScore: number;
      tiers: { priority: number; matchedCount: number; totalCount: number; matchedKinds: string[] }[];
      whiteCount: number;
      whiteStars: number;
      g1Wins: number;
    }[];
  };
  bestPairs: (
    target: string | number,
    opts?: Omit<FindPairsOptions, "targetCharaId" | "veterans"> & { uql?: string },
  ) => ReturnType<typeof findBestPairs>;
  optimizeTeamTrials: (
    opts?: TtOptimizeOptions & { calibration?: CalibrationBundle },
  ) => TtTeamResult;
  scoreTeamTrials: (
    slots: Partial<Record<TtTrack, CustomSlotInput[]>>,
    opts?: Omit<TtOptimizeOptions, "locks" | "excludeVeteranIds" | "allowDupStyle"> & {
      calibration?: CalibrationBundle;
    },
  ) => TtTeamResult;
  loadDump: (jsonOrRaw: string | unknown) => number;
};

declare global {
  interface Window {
    umaLegacy?: UmaLegacyWindowApi;
  }
}

export function registerWindowApi(handlers: {
  getVeterans: () => Veteran[];
  getFilter: () => FilterState;
  getCalibration?: () => CalibrationBundle;
  setFilter: (next: FilterState) => void;
  onAcceptVeterans: (next: Veteran[]) => void;
}) {
  const api: UmaLegacyWindowApi = {
    getVeterans: handlers.getVeterans,
    getFilter: handlers.getFilter,
    setFilter: handlers.setFilter,
    resetFilter: () => handlers.setFilter(emptyFilter()),
    query: (uql, opts) => {
      const veterans = handlers.getVeterans();
      const targetCharaId =
        opts?.target !== undefined ? resolveCharacterId(opts.target) : handlers.getFilter().affinity?.targetCharaId ?? null;
      const nextFilter: FilterState = {
        ...handlers.getFilter(),
        mode: "uql",
        uql,
        affinity: {
          ...(handlers.getFilter().affinity ?? emptyFilter().affinity!),
          targetCharaId,
        },
      };
      if (opts?.applyToUi) {
        handlers.setFilter(nextFilter);
      }
      const evalRes = evaluateRoster(veterans, nextFilter);
      return {
        totalMatches: evalRes.rows.length,
        diagnostic: compileUql(uql).diagnostic,
        results: evalRes.rows.map((r) => ({
          id: r.veteran.id,
          name: r.veteran.name,
          rankScore: r.veteran.rankScore,
          affinity: r.affinity?.total ?? null,
          priorityScore: r.priority.score,
          tiers: r.priority.tiers,
          whiteCount: r.veteran.whiteCount,
          whiteStars: r.veteran.whiteStars,
          g1Wins: r.veteran.g1WinCount ?? r.veteran.winSaddleCount,
        })),
      };
    },
    bestPairs: (target, opts) => {
      const targetCharaId = resolveCharacterId(target) ?? 0;
      const filter = opts?.uql
        ? { ...emptyFilter(), mode: "uql" as const, uql: opts.uql }
        : opts?.filter;
      return findBestPairs({
        targetCharaId,
        veterans: handlers.getVeterans(),
        filter,
        fixedPartner: opts?.fixedPartner,
        minAffinity: opts?.minAffinity,
        limit: opts?.limit,
        priorities: opts?.priorities,
      });
    },
    optimizeTeamTrials: (opts) => {
      const { calibration, ...rest } = opts ?? {};
      const activeCal = calibration ?? handlers.getCalibration?.() ?? emptyCalibrationBundle();
      return optimizeTeamTrials(handlers.getVeterans(), activeCal, rest);
    },
    scoreTeamTrials: (slots, opts) => {
      const { calibration, ...rest } = opts ?? {};
      const activeCal = calibration ?? handlers.getCalibration?.() ?? emptyCalibrationBundle();
      return scoreCustomTeamTrials(handlers.getVeterans(), activeCal, slots, rest);
    },
    loadDump: (jsonOrRaw) => {
      const text = typeof jsonOrRaw === "string" ? jsonOrRaw : JSON.stringify(jsonOrRaw);
      const parsed = parseDumpText(text);
      handlers.onAcceptVeterans(parsed);
      return parsed.length;
    },
  };

  window.umaLegacy = api;
}
