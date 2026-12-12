import { ResultHistory } from "./optimizerSession";
import { TT_TRACKS, type TtLockSpec } from "./teamTrials";
import type { TeamSimResponse } from "./ttSim";

export type TtConfigKeyInput = {
  mode: string;
  supportBonusPct: number;
  oppMargin: number;
  allowDupStyle: boolean;
  mood: number;
  locks: TtLockSpec[];
};

export type TtSlotEntry = {
  veteranId: number;
  style: string;
  isAce: boolean;
};

/**
 * Canonical config key for Team Trials optimization runs, sorting swaps/locks so
 * equivalent sets hit the same cached team regardless of swap order.
 */
export function buildTtConfigKey(rosterKey: string, cfg: TtConfigKeyInput): string {
  const sortedLocks = [...cfg.locks]
    .map((l) => `${l.track}:${l.veteranId}:${l.style ?? ""}`)
    .sort();
  return JSON.stringify({
    rosterKey,
    mode: cfg.mode,
    supportBonusPct: cfg.supportBonusPct,
    oppMargin: cfg.oppMargin,
    allowDupStyle: cfg.allowDupStyle,
    mood: cfg.mood,
    locks: sortedLocks,
  });
}

/** Extract canonical slot assignments from a simulated team response. */
export function slotsFromSimResponse(res: TeamSimResponse): Record<string, TtSlotEntry[]> {
  const out: Record<string, TtSlotEntry[]> = {};
  for (const t of TT_TRACKS) {
    const tr = res.tracks[t];
    out[t] = (tr?.runners ?? []).map((r) => ({
      veteranId: r.id,
      style: r.style,
      isAce: r.isAce,
    }));
  }
  return out;
}

/**
 * Canonical cache key for 50-match custom lineup scoring (`score_team`), independent of lock metadata.
 */
export function buildTtSlotsKey(
  rosterKey: string,
  cfg: Pick<TtConfigKeyInput, "supportBonusPct" | "oppMargin" | "mood">,
  slots: Record<string, TtSlotEntry[]>,
): string {
  const trackParts = TT_TRACKS.map((t) => {
    const list = (slots[t] ?? []).map((s) => `${s.veteranId}:${s.style}:${s.isAce ? 1 : 0}`);
    return `${t}=[${list.join(",")}]`;
  });
  return `${rosterKey}|sb=${cfg.supportBonusPct}|om=${cfg.oppMargin}|m=${cfg.mood}|${trackParts.join(";")}`;
}

export class TeamResultCache extends ResultHistory<TeamSimResponse> {}
