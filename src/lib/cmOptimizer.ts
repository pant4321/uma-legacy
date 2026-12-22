import { CM_VALIDATION_SEED, mergeCmCompEvals } from "./cmTypes";
import type { RunSession } from "./optimizerSession";
import { optimizerBudget } from "./optimizerBudget";
import type {
  CmComp,
  CmCompEval,
  CmEvalOptions,
  CmLockedSlot,
  CmOptimizeProgress,
  CmOptimizeResult,
  CmPreset,
  CmPresetMember,
  CmPresetTeam,
  CmScreenOptions,
  CmScreenResult,
  ScreenedCandidate,
} from './cmTypes';

export interface VeteranLike {
  id: number;
  cardId: number;
  charaId: number;
  rankScore: number;
  speed: number;
  stamina: number;
  power: number;
  guts: number;
  wit: number;
  aptitudes: {
    short: number;
    mile: number;
    middle: number;
    long: number;
    turf: number;
    dirt: number;
    nige: number;
    senko: number;
    sashi: number;
    oikomi: number;
  };
  skills: Array<{ id: number; level?: number }>;
}

/**
 * Generate valid unique-charaId 3-Uma comps from screened Ace & Support pools:
 *   - 3-Ace comps
 *   - 2-Ace + 1-Support comps
 *   - 1-Ace + 2-Support comps
 * Always respects 0..2 locked slots and caps Round 1 size cleanly for fast browser runs.
 */
export function generateCmCandidateComps(
  screen: CmScreenResult,
  locked: CmLockedSlot[] = [],
  maxComps = 80,
): CmComp[] {
  const lockedIds = new Set(locked.map((l) => l.vetId));
  const byVet = new Map<number, ScreenedCandidate>();
  for (const c of [...screen.aces, ...screen.supports]) {
    if (!byVet.has(c.vetId)) byVet.set(c.vetId, c);
  }

  const lockedCands = locked.map(l => {
    const found = byVet.get(l.vetId);
    if (!found) throw new Error(`Locked veteran ${l.vetId} was missing from screening. Check the roster or select a style.`);
    return { ...found, style: l.style ?? found.style, locked: true };
  });
  const lockedChars = new Set(lockedCands.map(c => c.charaId));
  if (locked.length > 3 || lockedChars.size !== locked.length) {
    throw new Error("CM locks must use distinct characters and fit in three slots.");
  }

  // Keep the highest-ranked build of each available character before alternatives.
  function shortlist(pool: ScreenedCandidate[], limit: number) {
    const chars = new Set<number>();
    const first: ScreenedCandidate[] = [], rest: ScreenedCandidate[] = [];
    for (const c of pool) {
      if (lockedIds.has(c.vetId) || lockedChars.has(c.charaId)) continue;
      (chars.has(c.charaId) ? rest : first).push(c);
      chars.add(c.charaId);
    }
    return [...first, ...rest].slice(0, limit);
  }
  // Include both the best simulated builds and distinct-character coverage.
  const bestBuilds = screen.aces.filter(c => !lockedChars.has(c.charaId)).slice(0, 10);
  const aces = [...new Set([...bestBuilds, ...shortlist(screen.aces, 10)])];
  const supports = shortlist(screen.supports, screen.supports.length);

  const seen = new Set<string>();
  const scored: Array<{ comp: CmComp; prior: number; strategy: string; aceIds: number[] }> = [];

  const tryAdd = (trio: ScreenedCandidate[], bonus = 0) => {
    if (trio.length !== 3) return;
    // Enforce unique vetId and unique charaId across the user's 3 Umas.
    if (
      trio[0].charaId === trio[1].charaId ||
      trio[0].charaId === trio[2].charaId ||
      trio[1].charaId === trio[2].charaId
    ) {
      return;
    }
    const sorted = [...trio].sort((a, b) => a.vetId - b.vetId);
    const key = sorted.map((c) => `${c.vetId}:${c.style}`).join('|');
    if (seen.has(key)) return;
    seen.add(key);

    const prior =
      sorted.reduce((acc, c) => acc + c.score, 0) + bonus;
    scored.push({
      comp: {
        id: `c_${scored.length}`,
        vetIds: [sorted[0].vetId, sorted[1].vetId, sorted[2].vetId],
        styles: [sorted[0].style, sorted[1].style, sorted[2].style],
      },
      prior,
      aceIds: sorted.filter(c => c.role === "ace").map(c => c.vetId),
      strategy: sorted.map(c => c.role).sort().join("|"),
    });
  };

  if (lockedCands.length >= 3) {
    tryAdd(lockedCands.slice(0, 3), 10);
  } else if (lockedCands.length === 2) {
    for (const c of [...aces, ...supports]) {
      tryAdd([lockedCands[0], lockedCands[1], c]);
    }
  } else if (lockedCands.length === 1) {
    const l0 = lockedCands[0];
    // 1 locked + 2 aces
    for (let i = 0; i < aces.length; i++) {
      for (let j = i + 1; j < aces.length; j++) {
        tryAdd([l0, aces[i], aces[j]], 0.2);
      }
    }
    // 1 locked + 1 ace + 1 support
    for (const a of aces) {
      for (const s of supports) {
        tryAdd([l0, a, s], 0.15);
      }
    }
    // 1 locked + 2 supports (e.g. locked xOguri + double debuffer)
    for (let i = 0; i < supports.length; i++) {
      for (let j = i + 1; j < supports.length; j++) {
        tryAdd([l0, supports[i], supports[j]], 0.1);
      }
    }
  } else {
    for (let i = 0; i < aces.length; i++) {
      for (let j = i + 1; j < aces.length; j++) {
        for (const third of aces.slice(j + 1)) tryAdd([aces[i], aces[j], third], 0.25);
        for (const support of supports) tryAdd([aces[i], aces[j], support], 0.2);
      }
      for (let j = 0; j < supports.length; j++) {
        for (const second of supports.slice(j + 1)) tryAdd([aces[i], supports[j], second], 0.15);
      }
    }
  }

  scored.sort((a, b) => b.prior - a.prior);
  if (maxComps >= scored.length && scored.length) return scored.map(e => e.comp);
  if (!scored.length && locked.length) throw new Error("No valid CM trio fits the locked slots.");
  const selected = new Set<typeof scored[number]>();
  const exposure = new Map<number, number>();
  function rotate(groups: (typeof scored)[], target: number, balance = false) {
    const uses = (entry: typeof scored[number]) =>
      Math.max(0, ...entry.aceIds.map(id => exposure.get(id) ?? 0));
    for (let i = 0; selected.size < target && groups.some(g => i < g.length); i++) {
      for (const group of groups) {
        if (!group[i] || selected.size >= target) continue;
        // Keep prior order within the least-exposed set, including multi-ace teams.
        if (balance) {
          let best = i;
          for (let j = i + 1; j < group.length; j++) {
            if (uses(group[j]) < uses(group[best])) best = j;
          }
          group.splice(i, 0, ...group.splice(best, 1));
        }
        const entry = group[i];
        selected.add(entry);
        for (const id of entry.aceIds) exposure.set(id, (exposure.get(id) ?? 0) + 1);
      }
    }
  }

  // 40 matched comparisons. Rotate distinct support character pairs first, then
  // allow alternate builds of the same debuffer character (e.g. 564 Escapades vs white-spam).
  const chars = new Map(supports.map(s => [s.vetId, s.charaId]));
  const matched = bestBuilds.map((ace, index) => {
    const seen = new Set<string>();
    const primary: typeof scored = [];
    const alts: typeof scored = [];
    for (const e of scored) {
      if (e.aceIds.length !== 1 || e.aceIds[0] !== ace.vetId) continue;
      const key = e.comp.vetIds.filter(id => id !== ace.vetId).map(id => chars.get(id)).sort().join();
      if (!seen.has(key)) {
        seen.add(key);
        primary.push(e);
      } else {
        alts.push(e);
      }
    }
    // Always test the strongest pair first, stagger remaining distinct pairs, then alternate builds.
    const head = primary.splice(0, 1);
    const offset = Math.floor(index / 2) % Math.max(1, primary.length);
    return head.concat(primary.slice(offset), primary.slice(0, offset), alts);
  });
  rotate(matched, Math.floor(maxComps / 2));
  // 24 strongest remaining teams, comparing priors within each role family.
  const families = [3, 2, 1, 0].map(n => scored.filter(e => e.aceIds.length === n && !selected.has(e)));
  rotate(families, Math.floor(maxComps * 0.8), true);
  // 16 exploration places, including less common helper strategies.
  const mixes = [...new Set(scored.map(e => e.strategy))].sort((a,b) => b.split("ace").length - a.split("ace").length);
  rotate(mixes.map(m => scored.filter(e => e.strategy === m && !selected.has(e))), maxComps, true);
  return [...selected].slice(0, maxComps).sort((a, b) => b.prior - a.prior).map((x, idx) => ({ ...x.comp, id: `c_${idx}` }));
}

// Revisit debuffer pairs around the leaders before eliminating teams. An
// off-style debuffer may help the team even when its own finish suffers.
export function refineDebuffers(
  leaders: CmComp[], supports: ScreenedCandidate[], veterans: VeteranLike[], locked: CmLockedSlot[],
  tested: CmComp[] = leaders,
): CmComp[] {
  const pool = supports.filter(s => s.role === "debuffer");
  const roster = new Map(veterans.map(v => [v.id, v]));
  const fixed = new Set(locked.map(l => l.vetId));
  const key = (c: CmComp) => c.vetIds.map((id, i) => id + ":" + c.styles[i]).join("|");
  const seen = new Set(tested.map(key));
  const result: CmComp[] = [];
  const choices = (id: number, style: CmComp["styles"][number]) =>
    fixed.has(id) || !pool.some(s => s.vetId === id) ? [style] : [1, 2, 3, 4] as const;

  // Cover all six pairings of four leading debuffers at first-round depth.
  const limit = 6 * 4 * 4;
  function addVariants(team: CmComp) {
    const [a, b, c] = team.vetIds.map((id, i) => choices(id, team.styles[i]));
    const fresh: CmComp[] = [];
    for (const x of a) for (const y of b) for (const z of c) {
      const next: CmComp = { ...team, id: "refine_" + (result.length + fresh.length), styles: [x, y, z] };
      if (!seen.has(key(next))) fresh.push(next);
    }
    // A partial grid in loop order would favor Front.
    if (result.length + fresh.length > limit) return;
    for (const c of fresh) seen.add(key(c));
    result.push(...fresh);
  }

  // Try supports from the highest-ranked teams first, regardless of their screening score.
  const rankedIds = new Set(leaders.flatMap(team => team.vetIds));
  const leading = [...rankedIds].flatMap(id => pool.filter(s => s.vetId === id));
  for (const team of leaders) {
    addVariants(team);
    const slots = team.vetIds.map((id, i) => ({ id, style: team.styles[i] }));
    for (const other of leading) {
      if (result.length >= limit) return result;
      if (slots.some(s => roster.get(s.id)?.charaId === other.charaId)) continue;
      for (const slot of slots) {
        if (fixed.has(slot.id) || !leading.some(s => s.vetId === slot.id)) continue;
        const swap = slots.map(s => s === slot ? { id: other.vetId, style: other.style } : s)
          .sort((a, b) => a.id - b.id);
        addVariants({
          id: "", vetIds: [swap[0].id, swap[1].id, swap[2].id],
          styles: [swap[0].style, swap[1].style, swap[2].style],
        });
      }
    }
  }
  return result;
}

export function trio(team: CmComp | CmCompEval) {
  return [...team.vetIds].sort((a,b) => a - b).join(",");
}

export function styleScore(trials: CmCompEval[]) {
  const rates = trials.map(e => e.teamWins / e.races);
  return (Math.max(...rates) + rates.reduce((sum, r) => sum + r, 0) / rates.length) / 2;
}

// Don't let many correlated style variants of one trio eliminate other
// competitive teams. Keep half the places for the best distinct trios.
export function promoteTeams(ranked: CmCompEval[], limit: number) {
  const seen = new Set<string>();
  const selected = new Set<CmCompEval>();
  for (const e of ranked) {
    const key = trio(e);
    if (seen.has(key)) continue;
    seen.add(key);
    selected.add(e);
    if (selected.size >= Math.floor(limit / 2)) break;
  }
  for (const e of ranked) {
    if (selected.size >= limit) break;
    selected.add(e);
  }
  // For complete 4x4 grids, compare trios across styles. Recheck every
  // style of the strongest trio on fresh opponents, including unlucky starts.
  const groups = new Map<string, CmCompEval[]>();
  for (const e of ranked) {
    const key = trio(e);
    const group = groups.get(key) ?? [];
    group.push(e);
    groups.set(key, group);
  }
  const wins = (group: CmCompEval[]) => group.reduce((sum, e) => sum + e.teamWins, 0);
  const best = [...groups.values()].filter(g => g.length === 16).sort((a, b) => wins(b) - wins(a))[0];
  for (const e of best ?? []) selected.add(e);
  return ranked.filter(e => selected.has(e));
}

// A hard top-five cut can separate teams by just one win. Allow up to
// twice the usual final-round work for teams within one standard error
// of fifth place. This is a search heuristic, not a significance test.
export function bestStylePerTrio(ranked: CmCompEval[]): CmCompEval[] {
  const seen = new Set<string>();
  const unique: CmCompEval[] = [];
  for (let i = 0; i < ranked.length; i++) {
    const e = ranked[i];
    const key = e.vetIds ? trio(e) : String(i);
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(e);
  }
  return unique;
}

export function finalists(ranked: CmCompEval[]) {
  const unique = bestStylePerTrio(ranked);
  let topTrios: CmCompEval[];
  if (unique.length <= 5) {
    topTrios = unique;
  } else {
    const cutoff = unique[4];
    const p = cutoff.teamWins / Math.max(1, cutoff.races);
    const slack = Math.sqrt(cutoff.races * p * (1 - p));
    topTrios = unique.slice(0, 10).filter(e => e.teamWins >= cutoff.teamWins - slack);
  }

  // Keep distinct-trio diversity while allowing close runner-up styles of the
  // leading two trios into Finals so noisy Round 2 draws don't lock in a worse style.
  const selected = new Set<CmCompEval>(topTrios);
  topTrios.slice(0, 2).forEach((leader, idx) => {
    if (!leader.vetIds) return;
    const key = trio(leader);
    const pL = leader.teamWins / Math.max(1, leader.races);
    const styleSlack = 2 * Math.sqrt(leader.races * pL * (1 - pL));
    const maxExtras = idx === 0 ? 3 : 2;
    let added = 0;
    for (const e of ranked) {
      if (selected.has(e) || !e.vetIds || trio(e) !== key) continue;
      if (e.teamWins < leader.teamWins - styleSlack) continue;
      selected.add(e);
      if (++added >= maxExtras) break;
    }
  });
  return ranked.filter(e => selected.has(e));
}

export interface CmRunnerBackend {
  screenCandidates: (
    veterans: VeteranLike[],
    preset: CmPreset,
    opts: CmScreenOptions,
    locked: CmLockedSlot[],
  ) => Promise<CmScreenResult>;
  evalComps: (
    veterans: VeteranLike[],
    comps: CmComp[],
    preset: CmPreset,
    opts: CmEvalOptions,
  ) => Promise<CmCompEval[]>;
}

// Successive halving with common random numbers and equal samples within each round.
export function screeningPlan(veterans: VeteranLike[], label: string, locked: CmLockedSlot[]) {
  const meters = Number(label.replaceAll(",", "").match(/(\d+)\s*m\b/i)?.[1]);
  const surface = /turf/i.test(label) ? "turf" : /dirt/i.test(label) ? "dirt" : undefined;
  const distance = meters <= 1400 ? "short" : meters <= 1800 ? "mile" : meters <= 2400 ? "middle" : "long";
  const fixed = new Set(locked.map(l => l.vetId));
  const eligible = new Set<number>();
  const keep = new Set(fixed);
  const groups = new Map<string, VeteranLike[]>();
  const styleCounts = new Map<number, number>();
  const priority = new Map<number, number>();
  if (meters && surface) for (const v of veterans) {
    const a = v.aptitudes;
    const styles = [a.nige, a.senko, a.sashi, a.oikomi];
    const best = Math.max(...styles);
    if (!fixed.has(v.id) && (a[surface] < 4 || a[distance] < 4 || best < 5)) continue;
    eligible.add(v.id);
    styleCounts.set(v.id, best < 5 || locked.some(l => l.vetId === v.id && l.style)
      ? 1 : styles.filter(apt => apt === best).length);
    // Only break simulation ties. Favor distance S, then course fit and rating.
    priority.set(v.id, Number(a[distance] >= 8) * 1e6 + (a[distance] + a[surface] + best) * 1000 + v.rankScore);
    if (a[distance] >= 8) keep.add(v.id);
    styles.forEach((apt, index) => {
      if (apt !== best) return;
      const key = v.cardId + "/" + index;
      const group = groups.get(key) ?? [];
      group.push(v);
      groups.set(key, group);
    });
  }
  for (const group of groups.values()) {
    group.sort((a, b) => b.rankScore - a.rankScore);
    for (const v of group.slice(0, 2)) keep.add(v.id);
  }
  // Small pools get extra styles from WASM up to 72 pairs.
  const prune = eligible.size > 72 && keep.size < eligible.size;
  return { styleCounts, eligible, keep, priority, prune };
}

// Exact one-sided paired sign test. Concordant wins and losses cancel.

export function pairedP(leader: CmCompEval, rival: CmCompEval) {
  const n = leader.races;
  if (n !== rival.races || !leader.winBits || !rival.winBits ||
      leader.winBits.length !== Math.ceil(n / 8) || rival.winBits.length !== Math.ceil(n / 8)) return 1;
  let wins = 0, losses = 0;
  for (let i = 0; i < n; i++) {
    const mask = 1 << (i % 8);
    const a = leader.winBits[i >> 3] & mask;
    const b = rival.winBits[i >> 3] & mask;
    if (a > b) wins++;
    if (b > a) losses++;
  }
  if (wins <= losses) return 1;
  // Normalize the binomial masses at the mode to avoid underflow at 2^-d.
  const d = wins + losses;
  const mode = Math.floor(d / 2);
  let mass = 1, sum = 0, tail = 0;
  for (let k = mode; k >= 0; k--) {
    sum += k * 2 === d ? mass : 2 * mass;
    if (k <= losses) tail += mass;
    mass *= k / (d - k + 1);
  }
  return tail / sum;
}

export async function pairedRound(
  comps: CmComp[], total: number, base: number,
  evaluate: (active: CmComp[], seeds: number, seedBase: number) => Promise<CmCompEval[]>,
) {
  const looks = Math.max(2, Math.ceil(total / 150));
  // Both stages, every planned interim look and every ordered pair. This
  // includes the choice of leader after seeing each batch.
  const alpha = 0.05 / (2 * (looks - 1) * comps.length * Math.max(1, comps.length - 1));
  const hasTrios = comps.every(c => Array.isArray(c.vetIds));
  const trioKey = (e: CmCompEval) => (hasTrios && e.vetIds ? trio(e) : e.id);
  const sums = new Map<string, CmCompEval>();
  const stopped: CmCompEval[] = [];
  let active = comps;
  let done = 0;
  while (done < total) {
    const seeds = Math.min(total - done, active.length <= 5 ? total : Math.ceil(total / looks));
    const chunk = await evaluate(active, seeds, base + done);
    for (const row of chunk) {
      const prev = sums.get(row.id);
      sums.set(row.id, prev ? mergeCmCompEvals([prev, row]) : row);
    }
    done += seeds;
    if (done === total) break;
    const ranked = active.map(c => sums.get(c.id)!).sort((a,b) => b.teamWins - a.teamWins);
    const seenTrios = new Set<string>();
    for (const rival of ranked) {
      const rivalKey = trioKey(rival);
      const isLeadingTrio = !seenTrios.has(rivalKey) && seenTrios.size < 5;
      seenTrios.add(rivalKey);
      if (isLeadingTrio) continue;
      const betterTrios = new Set<string>();
      for (const other of ranked) {
        if (other.teamWins <= rival.teamWins) break;
        if (pairedP(other, rival) < alpha) {
          betterTrios.add(trioKey(other));
          if (betterTrios.size === 5) break;
        }
      }
      if (betterTrios.size === 5) {
        stopped.push(rival);
        sums.delete(rival.id);
      }
    }
    active = active.filter(c => sums.has(c.id));
  }
  return { complete: [...sums.values()], stopped };
}


function selectTopPool(
  pool: ScreenedCandidate[],
  lockedIds: Set<number>,
  lockedChars: Set<number>,
  limit: number,
  minDistinctChars: number,
  maxPerChar = 2,
): ScreenedCandidate[] {
  const out: ScreenedCandidate[] = [];
  const usedVet = new Set<number>();
  const charCount = new Map<number, number>();

  for (const c of pool) {
    if (out.length >= Math.min(limit, minDistinctChars)) break;
    if (lockedIds.has(c.vetId) || lockedChars.has(c.charaId)) continue;
    if (usedVet.has(c.vetId) || (charCount.get(c.charaId) ?? 0) >= 1) continue;
    out.push(c);
    usedVet.add(c.vetId);
    charCount.set(c.charaId, 1);
  }
  for (const c of pool) {
    if (out.length >= limit) break;
    if (lockedIds.has(c.vetId) || lockedChars.has(c.charaId)) continue;
    if (usedVet.has(c.vetId) || (charCount.get(c.charaId) ?? 0) >= maxPerChar) continue;
    out.push(c);
    usedVet.add(c.vetId);
    charCount.set(c.charaId, (charCount.get(c.charaId) ?? 0) + 1);
  }
  return out;
}

export function buildTopPoolComps(
  screen: CmScreenResult,
  locked: CmLockedSlot[] = [],
  aceLimit = 5,
  supportLimit = 5,
): CmComp[] {
  const lockedIds = new Set(locked.map((l) => l.vetId));
  const byVet = new Map<number, ScreenedCandidate>();
  for (const c of [...screen.aces, ...screen.supports]) {
    if (!byVet.has(c.vetId)) byVet.set(c.vetId, c);
  }
  const lockedCands = locked.map((l) => {
    const found = byVet.get(l.vetId);
    if (!found) {
      throw new Error(`Locked veteran ${l.vetId} was missing from screening. Check the roster or select a style.`);
    }
    return { ...found, style: l.style ?? found.style, locked: true };
  });
  const lockedChars = new Set(lockedCands.map((c) => c.charaId));
  if (locked.length > 3 || lockedChars.size !== locked.length) {
    throw new Error("CM locks must use distinct characters and fit in three slots.");
  }

  const topAces = selectTopPool(screen.aces, lockedIds, lockedChars, aceLimit, Math.min(4, aceLimit), 2);
  const topSupports = selectTopPool(screen.supports, lockedIds, lockedChars, supportLimit, Math.min(4, supportLimit), 3);
  const soloCarryAces = topAces.slice(0, 3);

  const seen = new Set<string>();
  const comps: CmComp[] = [];
  const tryAdd = (members: ScreenedCandidate[]) => {
    if (members.length !== 3) return;
    if (
      members[0].charaId === members[1].charaId ||
      members[0].charaId === members[2].charaId ||
      members[1].charaId === members[2].charaId
    ) {
      return;
    }
    const sorted = [...members].sort((a, b) => a.vetId - b.vetId);
    const key = sorted.map((c) => `${c.vetId}:${c.style}`).join("|");
    if (seen.has(key)) return;
    seen.add(key);
    comps.push({
      id: `c_${comps.length}`,
      vetIds: [sorted[0].vetId, sorted[1].vetId, sorted[2].vetId],
      styles: [sorted[0].style, sorted[1].style, sorted[2].style],
    });
  };

  if (lockedCands.length >= 3) {
    tryAdd(lockedCands.slice(0, 3));
  } else if (lockedCands.length === 2) {
    const allSupports = selectTopPool(screen.supports, lockedIds, lockedChars, screen.supports.length, screen.supports.length, 3);
    for (const c of [...topAces, ...allSupports]) {
      tryAdd([lockedCands[0], lockedCands[1], c]);
    }
  } else if (lockedCands.length === 1) {
    const l0 = lockedCands[0];
    for (let i = 0; i < topAces.length; i++) {
      for (let j = i + 1; j < topAces.length; j++) tryAdd([l0, topAces[i], topAces[j]]);
      for (const s of topSupports) tryAdd([l0, topAces[i], s]);
    }
    for (let i = 0; i < topSupports.length; i++) {
      for (let j = i + 1; j < topSupports.length; j++) tryAdd([l0, topSupports[i], topSupports[j]]);
    }
  } else {
    for (let i = 0; i < topAces.length; i++) {
      for (let j = i + 1; j < topAces.length; j++) {
        for (let k = j + 1; k < topAces.length; k++) tryAdd([topAces[i], topAces[j], topAces[k]]);
        for (const s of topSupports) tryAdd([topAces[i], topAces[j], s]);
      }
    }
    for (const a of soloCarryAces) {
      for (let j = 0; j < topSupports.length; j++) {
        for (let k = j + 1; k < topSupports.length; k++) tryAdd([a, topSupports[j], topSupports[k]]);
      }
    }
  }
  if (!comps.length && locked.length) {
    throw new Error("No valid CM trio fits the locked slots.");
  }
  return comps;
}

function winsInFirstN(e: CmCompEval, n: number): number {
  if (!e.winBits || e.races <= n) return e.teamWins;
  let wins = 0;
  for (let i = 0; i < n; i++) {
    if (e.winBits[i >> 3] & (1 << (i % 8))) wins++;
  }
  return wins;
}

export function buildStyleVariantsForTrios(
  topTrios: CmCompEval[],
  screen: CmScreenResult,
  locked: CmLockedSlot[],
): CmComp[] {
  const fixedStyle = new Set(locked.filter((l) => l.style !== undefined).map((l) => l.vetId));
  const debufferIds = new Set(screen.supports.filter((s) => s.role === "debuffer").map((s) => s.vetId));

  // Collect alternate viable styles seen for multi-style aces during screening
  const aceAltStyles = new Map<number, Set<1 | 2 | 3 | 4>>();
  for (const a of screen.aces) {
    const set = aceAltStyles.get(a.vetId) ?? new Set<1 | 2 | 3 | 4>();
    set.add(a.style);
    aceAltStyles.set(a.vetId, set);
  }

  const seen = new Set(
    topTrios.map((e) => e.vetIds.map((id, i) => `${id}:${e.styles[i]}`).join("|")),
  );
  const variants: CmComp[] = [];
  const pushVariant = (vetIds: [number, number, number], styles: [1 | 2 | 3 | 4, 1 | 2 | 3 | 4, 1 | 2 | 3 | 4]) => {
    const k = vetIds.map((id, i) => `${id}:${styles[i]}`).join("|");
    if (seen.has(k)) return;
    seen.add(k);
    variants.push({ id: `st_${variants.length}`, vetIds: [...vetIds], styles: [...styles] });
  };

  for (const t of topTrios) {
    const debIdx = t.vetIds
      .map((id, i) => (!fixedStyle.has(id) && debufferIds.has(id) ? i : -1))
      .filter((i) => i >= 0);

    // Debuffers only test backline styles (Late/End) plus their own current/default style,
    // avoiding Front/Pace winner's-curse noise traps while cutting style-pass compute ~60%.
    const debStyles = (cur: 1 | 2 | 3 | 4): Array<1 | 2 | 3 | 4> =>
      [...new Set<1 | 2 | 3 | 4>([cur, 3, 4])];

    if (debIdx.length === 1) {
      const idx = debIdx[0];
      for (const st of debStyles(t.styles[idx] as 1 | 2 | 3 | 4)) {
        const next = [...t.styles] as [1 | 2 | 3 | 4, 1 | 2 | 3 | 4, 1 | 2 | 3 | 4];
        next[idx] = st;
        pushVariant(t.vetIds, next);
      }
    } else if (debIdx.length === 2) {
      const [i0, i1] = debIdx;
      const s0List = debStyles(t.styles[i0] as 1 | 2 | 3 | 4);
      const s1List = debStyles(t.styles[i1] as 1 | 2 | 3 | 4);
      for (const s0 of s0List) {
        for (const s1 of s1List) {
          const next = [...t.styles] as [1 | 2 | 3 | 4, 1 | 2 | 3 | 4, 1 | 2 | 3 | 4];
          next[i0] = s0;
          next[i1] = s1;
          pushVariant(t.vetIds, next);
        }
      }
    }

    // Also test alternate viable styles for any multi-style non-locked ace in the trio
    for (let i = 0; i < 3; i++) {
      const id = t.vetIds[i];
      if (fixedStyle.has(id) || debufferIds.has(id)) continue;
      const alts = aceAltStyles.get(id);
      if (!alts || alts.size <= 1) continue;
      for (const st of alts) {
        if (st === t.styles[i]) continue;
        const next = [...t.styles] as [1 | 2 | 3 | 4, 1 | 2 | 3 | 4, 1 | 2 | 3 | 4];
        next[i] = st;
        pushVariant(t.vetIds, next);
      }
    }
  }
  return variants;
}

export async function runCmOptimize(
  backend: CmRunnerBackend,
  veterans: VeteranLike[],
  preset: CmPreset,
  baseOpts: Omit<CmEvalOptions, 'seeds' | 'seedBase'>,
  locked: CmLockedSlot[] = [],
  onProgress?: (p: CmOptimizeProgress) => void,
  signal?: AbortSignal,
  workers = 8,
  session?: RunSession,
): Promise<CmOptimizeResult> {
  const t0 = performance.now();
  const { cmScreen } = session?.remember("initial", optimizerBudget(workers)) ?? optimizerBudget(workers);
  const checkAbort = () => {
    if (signal?.aborted) throw new DOMException('CM optimization cancelled', 'AbortError');
  };

  const seedBases = [500_000, 610_000, 620_000, CM_VALIDATION_SEED];
  const plan = screeningPlan(veterans, preset.meta.courseLabel ?? "", locked);
  const options = { ...baseOpts, seedBase: seedBases[0], maxAces: Math.max(72, veterans.length), maxSupports: 12 };
  let roster = veterans;
  let screenSeeds: number = cmScreen;
  if (plan.prune) {
    // An empty pair shard runs the full support/helper scan without any races.
    const end = Math.max(72, veterans.length);
    const scan = await backend.screenCandidates(veterans, preset, {
      ...options, screenSeeds: 4, pairShard: [end, end + 1],
    }, locked);
    checkAbort();
    for (const support of scan.supports) plan.keep.add(support.vetId);
    roster = veterans.filter(v => plan.keep.has(v.id));
    const count = roster.reduce((n,v) => n + (plan.styleCounts.get(v.id) ?? 0), 0);
    screenSeeds = Math.max(4, Math.floor(cmScreen * plan.eligible.size / Math.max(72, count)));
  }
  onProgress?.({
    stage: 'screening', label: `Screening candidates · ${screenSeeds} races per build and style`,
    completedUnits: 0, totalUnits: 1, candidateCount: roster.length,
  });
  const screen = await backend.screenCandidates(roster, preset, { ...options, screenSeeds, screenTies: plan.prune }, locked);
  checkAbort();
  screen.totalVeterans = veterans.length;
  screen.aces = [...screen.aces].sort((a,b) =>
    Number(b.locked) - Number(a.locked) || b.score - a.score || b.soloHpRate - a.soloHpRate ||
    (plan.priority.get(b.vetId) ?? 0) - (plan.priority.get(a.vetId) ?? 0) || a.vetId - b.vetId
  ).slice(0, 72);

  const measured = optimizerBudget(workers, {
    races: screen.screenedPairs * screenSeeds,
    elapsedMs: performance.now() - t0,
  });
  const [first, second, final] = (session?.remember("budget", measured) ?? measured).cmRounds;
  const rankEvals = (evals: CmCompEval[]) =>
    [...evals].sort((a, b) => {
      const wa = a.teamWins / Math.max(1, a.races);
      const wb = b.teamWins / Math.max(1, b.races);
      if (wb !== wa) return wb - wa;
      const t3a = a.memberTop3[0] + a.memberTop3[1] + a.memberTop3[2];
      const t3b = b.memberTop3[0] + b.memberTop3[1] + b.memberTop3[2];
      return t3b - t3a;
    });

  // Step 2: Sim-screen candidate supports alongside top 2 anchor aces so
  // debuffer/helper rankings come from actual races instead of static skill formulas.
  const lockedIds = new Set(locked.map((l) => l.vetId));
  const byVetScreen = new Map<number, ScreenedCandidate>();
  for (const c of [...screen.aces, ...screen.supports]) {
    if (!byVetScreen.has(c.vetId)) byVetScreen.set(c.vetId, c);
  }
  if (locked.length < 2 && screen.supports.length > 1) {
    const anchors: ScreenedCandidate[] = [];
    const anchorChars = new Set<number>();
    for (const l of locked) {
      const found = byVetScreen.get(l.vetId);
      if (found && !anchorChars.has(found.charaId)) {
        anchors.push({ ...found, style: l.style ?? found.style, locked: true });
        anchorChars.add(found.charaId);
      }
    }
    for (const a of screen.aces) {
      if (anchors.length >= 3) break;
      if (anchorChars.has(a.charaId)) continue;
      anchors.push(a);
      anchorChars.add(a.charaId);
    }
    if (anchors.length >= 2) {
      const supComps: CmComp[] = [];
      for (const s of screen.supports) {
        if (lockedIds.has(s.vetId)) continue;
        const pair = anchors.filter((a) => a.charaId !== s.charaId).slice(0, 2);
        if (pair.length < 2) continue;
        const members = [pair[0], pair[1], s].sort((a, b) => a.vetId - b.vetId);
        supComps.push({
          id: `sup_${s.vetId}`,
          vetIds: [members[0].vetId, members[1].vetId, members[2].vetId],
          styles: [members[0].style, members[1].style, members[2].style],
        });
      }
      if (supComps.length > 1) {
        const supSeeds = Math.max(45, first);
        onProgress?.({
          stage: 'screening',
          label: `Screening supports · ${supComps.length} builds × ${supSeeds} races`,
          completedUnits: 0,
          totalUnits: supComps.length,
          candidateCount: supComps.length,
        });
        const supEvals = await backend.evalComps(veterans, supComps, preset, {
          ...baseOpts,
          seeds: supSeeds,
          seedBase: 605_000,
        });
        checkAbort();
        const bySupVet = new Map<number, CmCompEval>(supEvals.map((e) => [Number(e.id.slice(4)), e]));
        screen.supports = [...screen.supports]
          .map((s) => {
            const ev = bySupVet.get(s.vetId);
            return ev ? { ...s, soloWinRate: ev.teamWins / Math.max(1, ev.races), score: ev.teamWins / Math.max(1, ev.races) } : s;
          })
          .sort((a, b) => {
            const ea = bySupVet.get(a.vetId);
            const eb = bySupVet.get(b.vetId);
            const wa = ea ? ea.teamWins / Math.max(1, ea.races) : -1;
            const wb = eb ? eb.teamWins / Math.max(1, eb.races) : -1;
            if (wb !== wa) return wb - wa;
            const t3a = ea ? ea.memberTop3[0] + ea.memberTop3[1] + ea.memberTop3[2] : 0;
            const t3b = eb ? eb.memberTop3[0] + eb.memberTop3[1] + eb.memberTop3[2] : 0;
            if (t3b !== t3a) return t3b - t3a;
            return b.score - a.score;
          });
      }
    }
  }

  // Step 3: Exhaustive Round 1 over top 5 aces × top 5 supports (zero heuristic rotation)
  const allComps = buildTopPoolComps(screen, locked, 5, locked.length === 1 ? 7 : 6);
  if (allComps.length === 0) {
    return { screen, topComps: [], totalCompsTested: 0, elapsedMs: performance.now() - t0 };
  }

  onProgress?.({
    stage: 'round1',
    label: `Round 1: ${allComps.length} comps × ${first} races`,
    completedUnits: 0,
    totalUnits: allComps.length,
    candidateCount: allComps.length,
  });
  const rankedFirst = rankEvals(
    await backend.evalComps(veterans, allComps, preset, {
      ...baseOpts,
      seeds: first,
      seedBase: seedBases[1],
    }),
  );
  checkAbort();

  const byId = new Map(allComps.map((c) => [c.id, c]));

  async function race(comps: CmComp[], total: number, base: number, stage: "round2" | "round3") {
    return pairedRound(comps, total, base, async (active, seeds, seedBase) => {
      checkAbort();
      onProgress?.({
        stage,
        label: `${stage === "round2" ? "Round 2" : "Finals"} · ${active.length} teams · races ${seedBase - base + 1}–${seedBase - base + seeds} of ${total}`,
        completedUnits: seedBase - base,
        batchUnits: seeds,
        totalUnits: total,
        candidateCount: active.length,
      });
      return backend.evalComps(veterans, active, preset, { ...baseOpts, seeds, seedBase });
    });
  }

  // Step 4: Round 2 on top 12 distinct trios (no style clones)
  const r2Inputs = bestStylePerTrio(rankedFirst).slice(0, 12).map((e) => byId.get(e.id)!);
  const secondRun = await race(r2Inputs, second, seedBases[2], "round2");
  const r2 = rankEvals(secondRun.complete);
  checkAbort();

  // Step 5: Style optimization ONLY on top 5 distinct trios from R2, paired on seedBases[2]
  const topTrios = bestStylePerTrio(r2).slice(0, 5);
  const styleVariants = buildStyleVariantsForTrios(topTrios, screen, locked);
  const styleSeeds = second;
  let styleEvals: CmCompEval[] = [];
  if (styleVariants.length) {
    onProgress?.({
      stage: 'round2',
      label: `Optimizing styles · ${styleVariants.length} variants × ${styleSeeds} races`,
      completedUnits: 0,
      totalUnits: styleVariants.length,
      candidateCount: styleVariants.length,
    });
    styleEvals = await backend.evalComps(veterans, styleVariants, preset, {
      ...baseOpts,
      seeds: styleSeeds,
      seedBase: seedBases[2],
    });
    checkAbort();
    for (const c of styleVariants) byId.set(c.id, c);
  }

  // Pick the single best style for each top trio using paired first-N-race comparison
  const allStyleTrials = [...topTrios, ...styleEvals];
  const r2WithStyles = [...r2, ...styleEvals];
  const finalInputs: CmComp[] = [];
  for (const t of topTrios) {
    const key = trio(t);
    const trials = allStyleTrials
      .filter((e) => trio(e) === key)
      .sort((a, b) => {
        const pa = winsInFirstN(a, styleSeeds);
        const pb = winsInFirstN(b, styleSeeds);
        if (pb !== pa) return pb - pa;
        const wa = a.teamWins / Math.max(1, a.races);
        const wb = b.teamWins / Math.max(1, b.races);
        if (wb !== wa) return wb - wa;
        const t3a = a.memberTop3[0] + a.memberTop3[1] + a.memberTop3[2];
        const t3b = b.memberTop3[0] + b.memberTop3[1] + b.memberTop3[2];
        return t3b - t3a;
      });
    finalInputs.push(byId.get(trials[0].id)!);
  }

  // Step 6: Finals on the 5 winning styles (1 per distinct trio)
  const finalRun = await race(finalInputs, final, seedBases[3], "round3");
  const r3 = rankEvals(finalRun.complete);
  checkAbort();
  onProgress?.({
    stage: 'done',
    label: 'Optimization complete',
    completedUnits: r3.length,
    totalUnits: r3.length,
    candidateCount: r3.length,
    bestWinRate: r3[0]?.teamWins / Math.max(1, r3[0]?.races ?? 1),
  });

  const rounds = [rankedFirst, r2WithStyles.concat(secondRun.stopped), r3.concat(finalRun.stopped)].map((round, stage) => new Map(round.map((e, index) => [
    e.id, { rank: index + 1, stopped: e.races < [first, second, final][stage], wins: e.teamWins, races: e.races },
  ])));
  const initial = new Set(allComps.map(c => c.id));
  return {
    screen,
    trace: {
      snapshot: preset.meta.snapshotId, tier: baseOpts.tier, lobby: baseOpts.lobbyFilter,
      parfait: baseOpts.parfait, customTeams: baseOpts.customOpponents?.length ?? 0,
      locked, screenSeeds, seedBases,
      teams: [...rankedFirst, ...styleEvals].map(e => ({
        ...byId.get(e.id)!,
        source: initial.has(e.id) ? "initial" : "refinement",
        rounds: rounds.flatMap(round => round.has(e.id) ? [round.get(e.id)!] : []),
      })),
    },
    topComps: bestStylePerTrio(r3).map(comp => {
      const key = trio(comp);
      const styleKey = (e: CmCompEval) => e.vetIds.map((id, i) => `${id}:${e.styles[i]}`).sort().join(",");
      const mainStyleKey = styleKey(comp);
      const seenStyles = new Set<string>([mainStyleKey]);
      const finalsAlts = [...r3, ...rankEvals(finalRun.stopped)]
        .filter(e => trio(e) === key && !seenStyles.has(styleKey(e)))
        .map(e => ({ e, round: "Finals" as const }));
      for (const { e } of finalsAlts) seenStyles.add(styleKey(e));
      const r2Alts = rankEvals(r2WithStyles)
        .filter(e => trio(e) === key && !seenStyles.has(styleKey(e)))
        .map(e => ({ e, round: "R2" as const }));
      const altStyles = [...finalsAlts, ...r2Alts]
        .slice(0, 2)
        .map(({ e, round }) => {
          // Align alt style order to match comp.vetIds order for clean UI display.
          const byVet = new Map(e.vetIds.map((id, i) => [id, e.styles[i]]));
          const aligned = comp.vetIds.map(id => byVet.get(id) ?? 2) as [1 | 2 | 3 | 4, 1 | 2 | 3 | 4, 1 | 2 | 3 | 4];
          return { styles: aligned, teamWins: e.teamWins, races: e.races, round };
        });
      return altStyles.length ? { ...comp, altStyles } : comp;
    }),
    totalCompsTested: rankedFirst.length + styleEvals.length,
    elapsedMs: performance.now() - t0,
  };
}

/** Phase 4 helper: Convert 3 veterans from the user's roster into a custom sparring opponent team. */
export function veteransToCustomOpponentTeam(
  vets: [VeteranLike, VeteranLike, VeteranLike],
  styles: [1 | 2 | 3 | 4, 1 | 2 | 3 | 4, 1 | 2 | 3 | 4],
  courseGround: number,
  courseDist: number,
  id = 'custom_sparring',
): CmPresetTeam {
  const distKey =
    courseDist <= 1400 ? 'short' : courseDist <= 1800 ? 'mile' : courseDist <= 2400 ? 'middle' : 'long';
  const styleKeys = ['nige', 'senko', 'sashi', 'oikomi'] as const;

  const members = vets.map((v, i): CmPresetMember => {
    const st = styles[i];
    const surfApt = courseGround === 2 ? v.aptitudes.dirt : v.aptitudes.turf;
    const distApt = v.aptitudes[distKey];
    const styleApt = v.aptitudes[styleKeys[st - 1]];
    const isRunaway = st === 1 && v.skills.some((s) => s.id === 202051);
    return {
      cardId: v.cardId,
      charaId: v.charaId,
      score: v.rankScore,
      role: isRunaway ? 'rabbit' : 'ace',
      style: st,
      isRunaway,
      stats: [v.speed, v.stamina, v.power, v.guts, v.wit],
      apt: [surfApt, distApt, styleApt],
      skills: v.skills.map((s) => [s.id, s.level ?? 1]),
    };
  }) as [CmPresetMember, CmPresetMember, CmPresetMember];

  return {
    id,
    band: 'custom',
    archetype: 'mixed',
    winRate: 0,
    members,
  };
}

/** Phase 4 helper: Parse pasted JSON (single CmPresetTeam, array of CmPresetTeam, or Hakuraku team object). */
export function parseCustomOpponentJson(raw: string): CmPresetTeam[] {
  const parsed = JSON.parse(raw);
  const list = Array.isArray(parsed)
    ? parsed
    : Array.isArray(parsed?.teams)
      ? parsed.teams
      : parsed?.team
        ? [parsed.team]
        : [parsed];

  const APT_MAP: Record<string, number> = { S: 8, A: 7, B: 6, C: 5, D: 4, E: 3, F: 2, G: 1 };
  const toApt = (x: unknown) =>
    typeof x === 'number' ? Math.max(1, Math.min(8, x)) : APT_MAP[String(x).toUpperCase()] ?? 7;

  const out: CmPresetTeam[] = [];
  for (let i = 0; i < list.length; i++) {
    const item = list[i];
    const rawMembers = item?.members;
    if (!Array.isArray(rawMembers) || rawMembers.length !== 3) continue;
    const members = rawMembers.map((m: Record<string, unknown>): CmPresetMember => {
      const racingStyle = Number(m.racingStyle ?? m.style ?? 2);
      const isRunaway = Boolean(m.isRunaway) || racingStyle === 5;
      const style = (isRunaway ? 1 : Math.max(1, Math.min(4, racingStyle))) as 1 | 2 | 3 | 4;
      const statsArr = (m.stats as number[]) ?? [1200, 800, 1000, 600, 800];
      const aptArr = (m.apt ?? m.aptitudes ?? [7, 7, 7]) as unknown[];
      const rawSkills = (m.skills as unknown[]) ?? [];
      const skills: Array<[number, number]> = rawSkills.map((sk) =>
        Array.isArray(sk)
          ? [Number(sk[0]), Number(sk[1] ?? 1)]
          : [Number((sk as { id: number }).id), Number((sk as { level?: number }).level ?? 1)],
      );
      return {
        cardId: Number(m.cardId ?? m.card ?? 100101),
        charaId: Number(m.charaId ?? m.chara ?? 1001),
        score: Number(m.score ?? m.rankScore ?? 20000),
        role: (m.role as 'ace' | 'debuffer' | 'rabbit') ?? 'ace',
        style,
        isRunaway,
        stats: [
          Number(statsArr[0]),
          Number(statsArr[1]),
          Number(statsArr[2]),
          Number(statsArr[3]),
          Number(statsArr[4]),
        ],
        apt: [toApt(aptArr[0]), toApt(aptArr[1]), toApt(aptArr[2])],
        skills,
      };
    }) as [CmPresetMember, CmPresetMember, CmPresetMember];

    out.push({
      id: String(item.id ?? `custom_${i}`),
      band: 'custom',
      archetype: 'mixed',
      winRate: Number(item.winRate ?? 0),
      members,
    });
  }
  if (out.length === 0) {
    throw new Error('No valid 3-Uma opponent teams found in pasted JSON');
  }
  return out;
}
