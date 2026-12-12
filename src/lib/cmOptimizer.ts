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
  if (!scored.length && locked.length) throw new Error("No valid CM trio fits the locked slots.");
  // Reserve up to three entries per role mix, then fill by score.
  const selected = new Set<typeof scored[number]>();
  for (let pass = 0; pass < 3; pass++) {
    const strategies = new Set<string>();
    for (const entry of scored) {
      if (selected.has(entry) || strategies.has(entry.strategy)) continue;
      strategies.add(entry.strategy);
      selected.add(entry);
    }
  }
  // Give each top build the strongest available teammates. Then rotate
  // between ace counts so raw debuff points cannot consume the entire budget.
  for (const ace of bestBuilds) {
    const entry = scored.find(e => e.aceIds.includes(ace.vetId));
    if (entry) selected.add(entry);
  }
  const families = [3, 2, 1, 0].map(n => scored.filter(e => e.aceIds.length === n && !selected.has(e)));
  for (let i = 0; selected.size < maxComps && selected.size < scored.length; i++) {
    for (const family of families) if (family[i]) selected.add(family[i]);
  }
  return [...selected].slice(0, maxComps).sort((a, b) => b.prior - a.prior).map((x, idx) => ({ ...x.comp, id: `c_${idx}` }));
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

  onProgress?.({
    stage: 'screening',
    label: `Screening candidates · ${cmScreen} races per build and style`,
    completedUnits: 0,
    totalUnits: 1,
    candidateCount: veterans.length,
  });

  const screen = await backend.screenCandidates(
    veterans,
    preset,
    {
      tier: baseOpts.tier,
      lobbyFilter: baseOpts.lobbyFilter,
      parfait: baseOpts.parfait,
      screenSeeds: cmScreen,
      seedBase: 500_000,
      maxAces: 72,
      maxSupports: 8,
      customOpponents: baseOpts.customOpponents,
    },
    locked,
  );
  checkAbort();

  const measured = optimizerBudget(workers, {
    races: screen.screenedPairs * cmScreen,
    elapsedMs: performance.now() - t0,
  });
  const [first, second, final] = (session?.remember("budget", measured) ?? measured).cmRounds;
  const allComps = generateCmCandidateComps(screen, locked, 80);
  if (allComps.length === 0) {
    return { screen, topComps: [], totalCompsTested: 0, elapsedMs: performance.now() - t0 };
  }

  const rankEvals = (evals: CmCompEval[]) =>
    [...evals].sort((a, b) => {
      const wa = a.teamWins / Math.max(1, a.races);
      const wb = b.teamWins / Math.max(1, b.races);
      if (wb !== wa) return wb - wa;
      const t3a = a.memberTop3[0] + a.memberTop3[1] + a.memberTop3[2];
      const t3b = b.memberTop3[0] + b.memberTop3[1] + b.memberTop3[2];
      return t3b - t3a;
    });

  onProgress?.({
    stage: 'round1',
    label: `Round 1: ${allComps.length} comps × ${first} races`,
    completedUnits: 0,
    totalUnits: allComps.length,
    candidateCount: allComps.length,
  });
  const r1 = rankEvals(
    await backend.evalComps(veterans, allComps, preset, {
      ...baseOpts,
      seeds: first,
      seedBase: 610_000,
    }),
  );
  checkAbort();

  const r2Comps = r1.slice(0, 20).map((e) => ({
    id: e.id,
    vetIds: e.vetIds as [number, number, number],
    styles: e.styles as [1 | 2 | 3 | 4, 1 | 2 | 3 | 4, 1 | 2 | 3 | 4],
  }));
  onProgress?.({
    stage: 'round2',
    label: `Round 2: ${r2Comps.length} comps × ${second} races`,
    completedUnits: 0,
    totalUnits: r2Comps.length,
    candidateCount: r2Comps.length,
    bestWinRate: r1[0].teamWins / Math.max(1, r1[0].races),
  });
  const r2 = rankEvals(
    await backend.evalComps(veterans, r2Comps, preset, {
      ...baseOpts,
      seeds: second,
      seedBase: 620_000,
    }),
  );
  checkAbort();

  const r3Comps = r2.slice(0, 5).map((e) => ({
    id: e.id,
    vetIds: e.vetIds as [number, number, number],
    styles: e.styles as [1 | 2 | 3 | 4, 1 | 2 | 3 | 4, 1 | 2 | 3 | 4],
  }));
  onProgress?.({
    stage: 'round3',
    label: `Round 3: Top ${r3Comps.length} comps × ${final} races`,
    completedUnits: 0,
    totalUnits: r3Comps.length,
    candidateCount: r3Comps.length,
    bestWinRate: r2[0].teamWins / Math.max(1, r2[0].races),
  });
  const r3 = rankEvals(
    await backend.evalComps(veterans, r3Comps, preset, {
      ...baseOpts,
      seeds: final,
      seedBase: 630_000,
    }),
  );

  checkAbort();
  onProgress?.({
    stage: 'done',
    label: 'Optimization complete',
    completedUnits: r3.length,
    totalUnits: r3.length,
    candidateCount: r3.length,
    bestWinRate: r3[0]?.teamWins / Math.max(1, r3[0]?.races ?? 1),
  });

  return {
    screen,
    topComps: r3,
    totalCompsTested: allComps.length,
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
