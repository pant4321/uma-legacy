import type { Veteran } from "../types";
import { TT_STYLE_LABELS, TT_TRACK_LABELS, TT_TRACKS, type TtLockSpec, type TtStyle, type TtTrack } from "./teamTrials";

export type SimMood = 4 | 5;
export type SimMode = "expected" | "ceiling";

export type SimRunnerStats = {
  rankScore: number;
  id: number;
  charaId: number;
  name: string;
  title: string;
  style: TtStyle;
  isAce: boolean;
  avgSkillPts: number;
  avgIndivPts: number;
  avgFinish: number;
  top3Pct: number;
  rushPct: number;
};

export type SimTrackResult = {
  track: TtTrack;
  trackRating: number;
  distinctStyles: number;
  avgBaseScore: number;
  avgSkillPts: number;
  winPct: number;
  trioPct: number;
  top5AllPct: number;
  runners: SimRunnerStats[];
};

export type TeamSimResponse = {
  matchesSimulated: number;
  supportBonusPct: number;
  oppMargin: number;
  mood: number;
  totalRating: number;
  avgRating: number;
  opponentBonusPct: number;
  meanScore: number;
  p90Score: number;
  maxScore: number;
  distinctStyles: number;
  warnings: string[];
  tracks: Partial<Record<TtTrack, SimTrackResult>>;
};

export type SimSlotInput = {
  veteranId: number;
  style: TtStyle;
  isAce?: boolean;
};

export type SimOptimizePayload = {
  veterans: ReturnType<typeof compactVeteransForSim>;
  mode?: SimMode;
  supportBonusPct?: number;
  oppMargin?: number;
  allowDupStyle?: boolean;
  mood?: SimMood;
  screenSeeds?: number;
  verifyMatches?: number;
  locks?: TtLockSpec[];
  excludeVeteranIds?: number[];
};

export type SimScorePayload = {
  veterans: ReturnType<typeof compactVeteransForSim>;
  slots: Partial<Record<TtTrack, SimSlotInput[]>>;
  matches?: number;
  supportBonusPct?: number;
  oppMargin?: number;
  mood?: SimMood;
};

/**
 * Strip sparks and family trees before sending roster payloads to the frame-exact Rust simulator.
 */
export function compactVeteransForSim(veterans: Veteran[]) {
  return veterans.map((v) => ({
    id: v.id,
    cardId: v.cardId,
    charaId: v.charaId,
    name: v.name,
    title: v.title,
    talentLevel: v.talentLevel,
    rarity: v.rarity,
    rankScore: v.rankScore,
    speed: v.speed,
    stamina: v.stamina,
    power: v.power,
    guts: v.guts,
    wit: v.wit,
    aptitudes: v.aptitudes,
    skills: v.skills,
  }));
}

async function postSimJson<TReq, TRes>(
  simBaseUrl: string,
  path: string,
  body: TReq,
  opts?: { signal?: AbortSignal; timeoutMs?: number },
): Promise<TRes> {
  const base = simBaseUrl.replace(/\/+$/, "");
  const timeoutMs = opts?.timeoutMs ?? 55000;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error(`Simulator timed out after ${timeoutMs}ms`)), timeoutMs);
  const onParentAbort = () => controller.abort(opts?.signal?.reason);
  if (opts?.signal) {
    if (opts.signal.aborted) controller.abort(opts.signal.reason);
    else opts.signal.addEventListener("abort", onParentAbort, { once: true });
  }

  try {
    const res = await fetch(`${base}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    if (!res.ok) {
      let detail = `Simulator returned HTTP ${res.status}`;
      try {
        const errJson = (await res.json()) as { error?: string };
        if (errJson?.error) detail = errJson.error;
      } catch {
        // ignore non-JSON error body
      }
      throw new Error(detail);
    }
    return (await res.json()) as TRes;
  } finally {
    clearTimeout(timer);
    opts?.signal?.removeEventListener("abort", onParentAbort);
  }
}

export async function callSimOptimize(
  simBaseUrl: string,
  payload: SimOptimizePayload,
  opts?: { signal?: AbortSignal; timeoutMs?: number },
): Promise<TeamSimResponse> {
  return postSimJson<SimOptimizePayload, TeamSimResponse>(simBaseUrl, "/tt-optimize", payload, opts);
}

export async function callSimScore(
  simBaseUrl: string,
  payload: SimScorePayload,
  opts?: { signal?: AbortSignal; timeoutMs?: number },
): Promise<TeamSimResponse> {
  return postSimJson<SimScorePayload, TeamSimResponse>(simBaseUrl, "/tt-score", payload, opts);
}

function fmtPct(n: number): string {
  return `${Math.round(n * 10) / 10}%`;
}

export function formatTeamSimText(
  res: TeamSimResponse,
  updatedAt?: string,
  uiUrl?: string,
): string {
  const lines: string[] = [];
  if (updatedAt) lines.push(`Roster updated: ${updatedAt}`);
  lines.push(
    `Team Trials Exact Simulation (${res.matchesSimulated} matches | Mood ${res.mood === 5 ? "Great" : "Good"} | Support +${res.supportBonusPct}% | Opp +${res.oppMargin})`,
  );
  lines.push(
    `Mean Score: ${Math.round(res.meanScore).toLocaleString()} | P90 Ceiling: ${Math.round(res.p90Score).toLocaleString()} | Max Roll: ${Math.round(res.maxScore).toLocaleString()}`,
  );
  lines.push(
    `Total Rating: ${Math.round(res.totalRating).toLocaleString()} (avg ${Math.round(res.avgRating).toLocaleString()}) | Opp Bonus: +${res.opponentBonusPct}% | Distinct Styles: ${res.distinctStyles}`,
  );
  if (res.warnings.length > 0) {
    lines.push(`Notes: ${res.warnings.join(" | ")}`);
  }
  lines.push("");

  for (const t of TT_TRACKS) {
    const tr = res.tracks[t];
    if (!tr) continue;
    lines.push(
      `=== ${TT_TRACK_LABELS[t]} (${Math.round(tr.trackRating).toLocaleString()} rtg · Win ${fmtPct(tr.winPct)} · Trio ${fmtPct(tr.trioPct)} · Top-5 All ${fmtPct(tr.top5AllPct)}) ===`,
    );
    if (tr.runners.length === 0) {
      lines.push("  (no runners)");
      continue;
    }
    for (const r of tr.runners) {
      const aceTag = r.isAce ? " [ACE]" : "";
      lines.push(
        `  - ${r.rankScore} · ${r.name}${aceTag} (${TT_STYLE_LABELS[r.style] ?? r.style}) | Indiv ${Math.round(r.avgIndivPts).toLocaleString()} | Skill ${Math.round(r.avgSkillPts).toLocaleString()} | AvgFinish #${r.avgFinish.toFixed(1)} | Top3 ${fmtPct(r.top3Pct)} | Rush ${fmtPct(r.rushPct)}`,
      );
    }
  }

  if (uiUrl) {
    lines.push("");
    lines.push(`Interactive Team Trials UI: ${uiUrl}`);
  }
  return lines.join("\n");
}
