import { DEFAULT_UI_BASE_URL, type runPairQuery, type runVeteranQuery } from "./queryApi";
import {
  TT_STYLE_LABELS,
  TT_STYLES,
  TT_TRACK_LABELS,
  TT_TRACKS,
  type CustomSlotInput,
  type TtLockSpec,
  type TtMode,
  type TtStatsWeight,
  type TtStyle,
  type TtTeamResult,
  type TtTrack,
} from "./teamTrials";

export function parseLocksParam(raw: string | null | undefined): TtLockSpec[] {
  if (!raw) return [];
  const out: TtLockSpec[] = [];
  for (const part of raw.split(",")) {
    const [trackRaw, idRaw, styleRaw] = part.trim().split(":");
    const track = trackRaw?.toLowerCase() as TtTrack;
    const veteranId = Number(idRaw);
    if (!TT_TRACKS.includes(track) || !Number.isFinite(veteranId)) continue;
    const style = styleRaw?.toLowerCase() as TtStyle | undefined;
    out.push({
      track,
      veteranId,
      style: style && TT_STYLES.includes(style) ? style : undefined,
    });
  }
  return out;
}

export function parseExcludeParam(raw: string | null | undefined): number[] {
  if (!raw) return [];
  return raw
    .split(",")
    .map((s) => Number(s.trim()))
    .filter((n) => Number.isFinite(n));
}

export function parseCustomSlotsParam(
  raw: string | null | undefined,
): Partial<Record<TtTrack, CustomSlotInput[]>> {
  const out: Partial<Record<TtTrack, CustomSlotInput[]>> = {};
  if (!raw) return out;
  for (const part of raw.split(",")) {
    const [trackRaw, idRaw, styleRaw, aceRaw] = part.trim().split(":");
    const track = trackRaw?.toLowerCase() as TtTrack;
    const veteranId = Number(idRaw);
    const style = styleRaw?.toLowerCase() as TtStyle;
    if (!TT_TRACKS.includes(track) || !Number.isFinite(veteranId) || !TT_STYLES.includes(style)) {
      continue;
    }
    const arr = out[track] ?? [];
    arr.push({
      veteranId,
      style,
      isAce: aceRaw === "ace" || aceRaw === "1" || aceRaw === "true",
    });
    out[track] = arr;
  }
  return out;
}

export function buildTeamTrialsUiUrl(params: {
  uiBaseUrl?: string;
  dataUrl: string;
  mode: TtMode;
  statsWeight: TtStatsWeight;
  supportBonusPct: number;
  oppMargin: number;
  allowDupStyle: boolean;
  lockParam?: string | null;
}): string {
  const u = new URL(params.uiBaseUrl || DEFAULT_UI_BASE_URL);
  u.searchParams.set("tab", "tt");
  u.searchParams.set("data", params.dataUrl);
  if (params.mode !== "expected") u.searchParams.set("mode", params.mode);
  if (params.statsWeight !== "balanced") u.searchParams.set("statsWeight", params.statsWeight);
  if (params.supportBonusPct !== 25) {
    u.searchParams.set("supportBonus", String(params.supportBonusPct));
  }
  if (params.oppMargin !== 5000) u.searchParams.set("oppMargin", String(params.oppMargin));
  if (!params.allowDupStyle) u.searchParams.set("allowDupStyle", "false");
  if (params.lockParam) u.searchParams.set("lock", params.lockParam);
  return u.toString();
}

export function serializeTeamResult(res: TtTeamResult, updatedAt?: string, uiUrl?: string) {
  const tracks: Record<string, unknown> = {};
  for (const t of TT_TRACKS) {
    const tr = res.tracks[t];
    tracks[t] = {
      track: t,
      trackBaseScore: Math.round(tr.trackBaseScore),
      trackRating: tr.trackRating,
      distinctStyles: tr.distinctStyles,
      runners: tr.runners.map((r) => ({
        rankScore: r.veteran.rankScore,
        id: r.veteran.id,
        charaId: r.veteran.charaId,
        name: r.veteran.name,
        title: r.veteran.title,
        style: r.style,
        isAce: r.isAce,
        locked: Boolean(r.locked),
        aptitudes: { surface: r.surfaceApt, distance: r.distanceApt, style: r.styleApt },
        stats: {
          speed: r.veteran.speed,
          stamina: r.veteran.stamina,
          power: r.veteran.power,
          guts: r.veteran.guts,
          wit: r.veteran.wit,
          staminaSurvivalPct: Math.round(r.staminaSurvivalRate * 100),
          maxSurvivedDistance: r.maxSurvivedDistance,
          avgRequiredStamina: r.avgRequiredStamina,
          lowStamina: r.lowStamina,
        },
        skillEv: Math.round(r.skillEv),
        placementEv: Math.round(r.placementEv),
        activeGoldCount: r.activeGoldCount,
        deadSkillCount: r.deadSkillCount,
        unknownSkillCount: r.unknownSkillCount,
        unknownSkillNames: r.unknownSkillNames,
        skills: r.skills.map((sk) => ({
          id: sk.id,
          name: sk.name,
          kind: sk.kind,
          effectiveRate: Math.round(sk.effectiveRate * 1000) / 1000,
          expectedPoints: Math.round(sk.expectedPoints),
          status: sk.status,
          ...(sk.note ? { note: sk.note } : {}),
        })),
      })),
      alternatives: tr.alternatives.slice(0, 8).map((a) => ({
        rankScore: a.veteran.rankScore,
        id: a.veteran.id,
        name: a.veteran.name,
        title: a.veteran.title,
        style: a.style,
        skillEv: Math.round(a.skillEv),
        activeGoldCount: a.activeGoldCount,
      })),
    };
  }

  return {
    updatedAt: updatedAt ?? null,
    ...(uiUrl ? { uiUrl } : {}),
    mode: res.mode,
    statsWeight: res.statsWeight,
    supportBonusPct: res.supportBonusPct,
    oppMargin: res.oppMargin,
    calibrationDate: res.calibrationDate,
    estimatedMatchScore: res.estimatedMatchScore,
    totalBaseScore: res.totalBaseScore,
    totalRating: res.totalRating,
    avgRating: res.avgRating,
    runnerCount: res.runnerCount,
    opponentBonusPct: res.opponentBonusPct,
    totalMultiplier: res.totalMultiplier,
    distinctStyleCount: res.distinctStyleCount,
    totalUnknownSkills: res.totalUnknownSkills,
    unknownSkillNames: res.unknownSkillNames,
    warnings: res.warnings,
    tracks,
  };
}

export function formatTeamTrialsText(
  res: TtTeamResult,
  updatedAt?: string,
  uiUrl?: string,
): string {
  const lines = [
    `Updated: ${updatedAt ?? "unknown"} | Calibration: ${res.calibrationDate?.slice(0, 10) ?? "fallback"} | Mode: ${res.mode} (${res.statsWeight})`,
    `Est. Match Score: ${res.estimatedMatchScore.toLocaleString()} | Base: ${res.totalBaseScore.toLocaleString()} | Rating: ${res.totalRating.toLocaleString()} (avg ${res.avgRating.toLocaleString()} over ${res.runnerCount}) | Opp Bonus: +${res.opponentBonusPct}% (${res.totalMultiplier}x) | Styles: ${res.distinctStyleCount}/15`,
  ];
  if (uiUrl) lines.push(`UI: ${uiUrl}`);
  if (res.warnings.length > 0) {
    lines.push(`Warnings: ${res.warnings.join(" | ")}`);
  }
  if (res.totalUnknownSkills > 0) {
    lines.push(`Uncalibrated skills (${res.totalUnknownSkills}): ${res.unknownSkillNames.join(", ")}`);
  }
  lines.push("");

  for (const t of TT_TRACKS) {
    const tr = res.tracks[t];
    lines.push(
      `=== ${TT_TRACK_LABELS[t].toUpperCase()} (Rating ${tr.trackRating.toLocaleString()}, ${tr.distinctStyles}/3 styles) ===`,
    );
    for (const r of tr.runners) {
      const v = r.veteran;
      const flags = [
        r.isAce ? "ACE" : "",
        r.lowStamina
          ? `LOW_STA(${Math.round(r.staminaSurvivalRate * 100)}% <=${r.maxSurvivedDistance}m)`
          : "",
        r.unknownSkillCount > 0 ? `EST(${r.unknownSkillCount})` : "",
      ].filter(Boolean);
      lines.push(
        `  [${v.rankScore}] ${v.name} [${v.title}] (ID ${v.id}) | ${TT_STYLE_LABELS[r.style]}(${r.styleApt}) | ${r.activeGoldCount}G | SkEV ${Math.round(r.skillEv)} | Spd ${v.speed} Sta ${v.stamina} Pow ${v.power} Wit ${v.wit}${flags.length ? ` | ${flags.join(", ")}` : ""}`,
      );
    }
  }
  return lines.join("\n");
}

export function formatQueryText(
  uiUrl: string,
  res: ReturnType<typeof runVeteranQuery>,
  updatedAt?: string,
): string {
  const lines = [
    `Updated: ${updatedAt ?? "unknown"} | Roster: ${res.totalRoster} | Matches: ${res.totalMatches}`,
    `UI: ${uiUrl}`,
    "",
  ];
  res.results.forEach((r, idx) => {
    const aff = r.affinity !== null ? `${r.grade ?? ""}${r.affinity}` : "-";
    const blues = r.treeBlues.map((s) => `${s.name} ${s.stars}★`).join(", ");
    const pinks = r.treePinks.map((s) => `${s.name} ${s.stars}★`).join(", ");
    const whites = r.treeWhites
      .slice(0, 8)
      .map((s) => `${s.name} ${s.stars}★`)
      .join(", ");
    lines.push(
      `${idx + 1}. ${r.name} [${r.title}] (ID ${r.id}, ${r.rankScore}, G1 ${r.g1Wins}, ${r.createdText}) | Score ${r.priorityScore} | Aff ${aff}`,
    );
    lines.push(`   Blue: ${blues || "-"} | Pink: ${pinks || "-"}`);
    lines.push(`   White (${r.whiteCount}, ${r.whiteStars}★): ${whites || "-"}`);
  });
  return lines.join("\n");
}

export function formatPairsText(
  uiUrl: string,
  res: ReturnType<typeof runPairQuery>,
  updatedAt?: string,
): string {
  const lines = [
    `Updated: ${updatedAt ?? "unknown"} | Roster: ${res.totalRoster} | Pairs: ${res.totalPairs}`,
    `UI: ${uiUrl}`,
    "",
  ];
  res.results.forEach((p, idx) => {
    const blues = p.blueSummary.map((s) => `${s.name} ${s.stars}★`).join(", ");
    const pinks = p.pinkSummary.map((s) => `${s.name} ${s.stars}★`).join(", ");
    const hits = p.matchedPriorities
      .map((h) => `${h.kind} ${h.totalStars}★ (${h.inheritPct}%)`)
      .join(", ");
    lines.push(
      `${idx + 1}. ${p.p1.name} (ID ${p.p1.id}, ${p.p1.rankScore}) + ${p.p2.name} (ID ${p.p2.id}, ${p.p2.rankScore}) | Score ${p.combinedScore} | ${p.grade}${p.affinity}`,
    );
    lines.push(
      `   Blue: ${blues || "-"} | Pink: ${pinks || "-"} | Whites: ${p.whiteCount} (${p.whiteStars}★)`,
    );
    if (hits) lines.push(`   Priorities: ${hits}`);
  });
  return lines.join("\n");
}
