import type { ScreenedCandidate } from "../lib/cmTypes";
import type { Aptitudes, Veteran } from "../types";

export type StyleNum = 1 | 2 | 3 | 4;
export type SlotConfig = { vetId: number; style: StyleNum };
export type LockDraft = { enabled: boolean; vetId: number; style: 0 | StyleNum };

export const STYLE_LABELS: Record<StyleNum, string> = {
  1: "Front",
  2: "Pace",
  3: "Late",
  4: "End",
};

export const ROLE_LABELS: Record<ScreenedCandidate["role"], string> = {
  ace: "Ace",
  debuffer: "Debuffer",
  runaway: "Runaway",
  front_helper: "Front Helper",
};

export const STYLE_APT_KEYS: Record<StyleNum, keyof Aptitudes> = {
  1: "nige",
  2: "senko",
  3: "sashi",
  4: "oikomi",
};

export const ARCHETYPE_LABELS: Record<string, string> = {
  runaway: "Runaway",
  double_debuffer: "Double Debuffer",
  front_heavy: "Front-Heavy",
  pace_heavy: "Pace-Heavy",
  backliner: "Backliner",
  mixed: "Mixed",
};

export function bestStyleForVeteran(v: Veteran): StyleNum {
  const candidates: Array<{ style: StyleNum; apt: number }> = [
    { style: 1, apt: v.aptitudes.nige },
    { style: 2, apt: v.aptitudes.senko },
    { style: 3, apt: v.aptitudes.sashi },
    { style: 4, apt: v.aptitudes.oikomi },
  ];
  candidates.sort((a, b) => b.apt - a.apt);
  return candidates[0].style;
}

export function parseCourseDist(courseLabel?: string): number {
  if (!courseLabel) return 2000;
  const match = courseLabel.replace(/,/g, "").match(/(\d{4})\s*m/i);
  return match ? Number(match[1]) : 2000;
}

export function isCourseEligible(v: Veteran, ground: number, distM: number): boolean {
  const surfApt = ground === 2 ? v.aptitudes.dirt : v.aptitudes.turf;
  const distApt =
    distM <= 1400
      ? v.aptitudes.short
      : distM <= 1800
        ? v.aptitudes.mile
        : distM <= 2400
          ? v.aptitudes.middle
          : v.aptitudes.long;
  return surfApt >= 4 && distApt >= 4;
}

export function partitionVeteransByCourse(
  options: Veteran[],
  ground: number,
  distM: number,
): { eligible: Veteran[]; other: Veteran[] } {
  const eligible: Veteran[] = [];
  const other: Veteran[] = [];
  for (const v of options) {
    if (isCourseEligible(v, ground, distM)) {
      eligible.push(v);
    } else {
      other.push(v);
    }
  }
  return { eligible, other };
}

export function defaultThreeSlots(
  veterans: Veteran[],
  ground: number,
  distM = 2000,
): [SlotConfig, SlotConfig, SlotConfig] | null {
  const sorted = [...veterans].sort((a, b) => {
    const aElig = isCourseEligible(a, ground, distM) ? 1 : 0;
    const bElig = isCourseEligible(b, ground, distM) ? 1 : 0;
    if (aElig !== bElig) return bElig - aElig;
    return b.rankScore - a.rankScore;
  });

  const picked: SlotConfig[] = [];
  const usedCharas = new Set<number>();
  for (const v of sorted) {
    if (usedCharas.has(v.charaId)) continue;
    usedCharas.add(v.charaId);
    picked.push({ vetId: v.id, style: bestStyleForVeteran(v) });
    if (picked.length === 3) break;
  }
  if (picked.length < 3) return null;
  return [picked[0], picked[1], picked[2]];
}

export function fmtPct(num: number, den: number): string {
  if (den <= 0) return "0.0%";
  return `${((num / den) * 100).toFixed(1)}%`;
}

export function fmtDeltaPct(delta: number): string {
  const pct = delta * 100;
  const sign = pct > 0 ? "+" : "";
  return `${sign}${pct.toFixed(1)}%`;
}
