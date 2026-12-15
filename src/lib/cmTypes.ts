export const CM_VALIDATION_SEED = 230_000;

export type CmTier = 'finals' | 'graded_a' | 'graded_b' | 'open';

export type CmLobbyFilter =
  | 'all'
  | 'runaway'
  | 'double_debuffer'
  | 'front_heavy'
  | 'pace_heavy'
  | 'backliner'
  | 'mixed';

export interface CmPresetIndexEntry {
  cmId: number;
  cmKey: string;
  name: string;
  courseLabel: string;
  conditionsLabel: string;
  snapshotAt: string;
  sampledTeams: number;
  url: string;
}

export interface CmPresetIndex {
  currentCmId: number;
  updatedAt: string;
  presets: CmPresetIndexEntry[];
}

export interface CmPresetMeta {
  cmId: number;
  cmKey?: string;
  snapshotId: string;
  name: string;
  courseLabel?: string;
  conditionsLabel?: string;
  courseId: number;
  ground: number;
  weather: number;
  season: number;
  time?: number;
  source: string;
  snapshotAt: string;
  sourceWindow?: string;
  sourceTeams: number;
  sampledTeams: number;
  debufferThreshold: number;
}

export interface CmPresetMember {
  cardId: number;
  charaId: number;
  score: number;
  role: 'ace' | 'debuffer' | 'rabbit';
  style: 1 | 2 | 3 | 4;
  isRunaway: boolean;
  stats: [number, number, number, number, number];
  apt: [number, number, number];
  skills: Array<[number, number]>;
}

export interface CmPresetTeam {
  id: string;
  band: 'finals' | 'graded_a' | 'graded_b' | 'custom';
  archetype: Exclude<CmLobbyFilter, 'all'>;
  winRate: number;
  members: [CmPresetMember, CmPresetMember, CmPresetMember];
}

export interface CmPreset {
  schemaVersion: number;
  meta: CmPresetMeta;
  teams: CmPresetTeam[];
}

export interface CmComp {
  id: string;
  vetIds: [number, number, number];
  styles: [1 | 2 | 3 | 4, 1 | 2 | 3 | 4, 1 | 2 | 3 | 4];
}

export interface CmLockedSlot {
  vetId: number;
  style?: 1 | 2 | 3 | 4;
}

export interface CmEvalOptions {
  tier: CmTier;
  lobbyFilter: CmLobbyFilter;
  parfait: boolean;
  seeds: number;
  seedBase: number;
  customOpponents?: CmPresetTeam[];
}

export interface CmScreenOptions {
  screenTies?: boolean;
  pairShard?: [number, number];
  tier: CmTier;
  lobbyFilter: CmLobbyFilter;
  parfait: boolean;
  screenSeeds?: number;
  seedBase?: number;
  maxAces?: number;
  maxSupports?: number;
  customOpponents?: CmPresetTeam[];
}

export interface ScreenedCandidate {
  vetId: number;
  charaId: number;
  style: 1 | 2 | 3 | 4;
  role: 'ace' | 'debuffer' | 'runaway' | 'front_helper';
  soloWinRate: number;
  soloTop3Rate: number;
  soloHpRate: number;
  score: number;
  goldDebuffs: number;
  whiteDebuffs: number;
  hasRunaway: boolean;
  locked: boolean;
}

export interface CmScreenResult {
  aces: ScreenedCandidate[];
  supports: ScreenedCandidate[];
  screenedPairs: number;
  totalVeterans: number;
  filteredPoolSize: number;
  lowSampleWarning: boolean;
}

export interface ArchetypeBreakdown {
  races: number;
  teamWins: number;
}

export interface CmCompEval {
  /** One bit per scheduled race, least significant bit first. */
  winBits?: number[];
  id: string;
  vetIds: [number, number, number];
  styles: [number, number, number];
  races: number;
  teamWins: number;
  memberWins: [number, number, number];
  memberTop3: [number, number, number];
  memberHpSurvived: [number, number, number];
  memberFullSpurt: [number, number, number];
  memberUniqueProcs: [number, number, number];
  winsByArchetype: Record<string, ArchetypeBreakdown>;
  filteredPoolSize: number;
  lowSampleWarning: boolean;
  /** Runner-up style combinations for the same 3-Uma trio from earlier rounds (UI summary only). */
  altStyles?: Array<{
    styles: [1 | 2 | 3 | 4, 1 | 2 | 3 | 4, 1 | 2 | 3 | 4];
    teamWins: number;
    races: number;
    round?: "Finals" | "R2";
  }>;
}

export interface CmOptimizeProgress {
  batchUnits?: number;
  stage: 'screening' | 'round1' | 'round2' | 'round3' | 'done';
  label: string;
  completedUnits: number;
  totalUnits: number;
  candidateCount: number;
  bestWinRate?: number;
}

export interface CmSearchTrace {
  snapshot: string;
  tier: CmTier;
  lobby: CmLobbyFilter;
  parfait: boolean;
  customTeams: number;
  locked: CmLockedSlot[];
  screenSeeds: number;
  seedBases: number[];
  teams: (CmComp & {
    source: "initial" | "refinement";
    rounds: { stopped?: boolean; rank: number; wins: number; races: number }[];
  })[];
}

export interface CmOptimizeResult {
  trace?: CmSearchTrace;
  screen: CmScreenResult;
  topComps: CmCompEval[];
  totalCompsTested: number;
  elapsedMs: number;
}

/** Wilson 95% confidence interval for win rate [low, high] in 0..1. */
export function wilsonCI95(wins: number, n: number): [number, number] {
  if (n <= 0) return [0, 0];
  const z = 1.959963984540054;
  const p = wins / n;
  const d = 1 + (z * z) / n;
  const center = (p + (z * z) / (2 * n)) / d;
  const radius = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / d;
  return [Math.max(0, center - radius), Math.min(1, center + radius)];
}

/** Merge worker shards for the same CmComp (when splitting races across workers). */
export function mergeCmCompEvals(shards: CmCompEval[]): CmCompEval {
  if (shards.length === 0) {
    throw new Error('Cannot merge empty CmCompEval shard list');
  }
  const first = shards[0];
  const merged: CmCompEval = {
    ...first,
    winBits: shards.every(s => s.winBits?.length === Math.ceil(s.races / 8))
      ? Array(Math.ceil(shards.reduce((n, s) => n + s.races, 0) / 8)).fill(0) : undefined,
    races: 0,
    teamWins: 0,
    memberWins: [0, 0, 0],
    memberTop3: [0, 0, 0],
    memberHpSurvived: [0, 0, 0],
    memberFullSpurt: [0, 0, 0],
    memberUniqueProcs: [0, 0, 0],
    winsByArchetype: {},
  };
  for (const s of shards) {
    if (merged.winBits && s.winBits) {
      for (let i = 0; i < s.races; i++) {
        const j = merged.races + i;
        if (s.winBits[i >> 3] & (1 << (i % 8))) merged.winBits[j >> 3] |= 1 << (j % 8);
      }
    }
    merged.races += s.races;
    merged.teamWins += s.teamWins;
    for (let i = 0; i < 3; i++) {
      merged.memberWins[i] += s.memberWins[i];
      merged.memberTop3[i] += s.memberTop3[i];
      merged.memberHpSurvived[i] += s.memberHpSurvived[i];
      merged.memberFullSpurt[i] += s.memberFullSpurt[i];
      merged.memberUniqueProcs[i] += s.memberUniqueProcs[i];
    }
    for (const [k, v] of Object.entries(s.winsByArchetype)) {
      const cur = merged.winsByArchetype[k] ?? { races: 0, teamWins: 0 };
      cur.races += v.races;
      cur.teamWins += v.teamWins;
      merged.winsByArchetype[k] = cur;
    }
  }
  return merged;
}

/** Compute observed style distribution for a tier band on the client. */
export function computeStyleMix(preset: CmPreset, tier: CmTier) {
  const band = tier === 'open' ? 'graded_b' : tier;
  const teams = preset.teams.filter((t) => t.band === band);
  const counts = { runaway: 0, front: 0, pace: 0, late: 0, end: 0, debuffer: 0, total: 0 };
  for (const t of teams) {
    for (const m of t.members) {
      counts.total++;
      if (m.role === 'debuffer') counts.debuffer++;
      else if (m.isRunaway) counts.runaway++;
      else if (m.style === 1) counts.front++;
      else if (m.style === 2) counts.pace++;
      else if (m.style === 3) counts.late++;
      else counts.end++;
    }
  }
  return counts;
}

// Shared seeds give paired win differences in [-1, 1]. Hoeffding's bound
// needs no independence between teams. Cover every pair before choosing #1.
export function cmGapMargin95(races: number, finalists: number): number {
  const pairs = finalists * (finalists - 1) / 2;
  if (races <= 0 || pairs < 1) return 2;
  return Math.sqrt(2 * Math.log(2 * pairs / 0.05) / races);
}
