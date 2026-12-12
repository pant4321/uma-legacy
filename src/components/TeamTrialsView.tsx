import { readRun, RunSession } from "../lib/optimizerSession";
import { useEffect, useMemo, useRef, useState } from "react";
import bundledSkillsRaw from "../data/skills.json";
import {
  TT_STYLE_LABELS,
  TT_STYLES,
  TT_TRACK_LABELS,
  TT_TRACKS,
  type TtLockSpec,
  type TtStyle,
  type TtTrack,
} from "../lib/teamTrials";
import { compactVeteransForSim, type SimMood, type SimRunnerStats, type TeamSimResponse } from "../lib/ttSim";
import {
  buildTtConfigKey,
  buildTtSlotsKey,
  slotsFromSimResponse,
  TeamResultCache,
} from "../lib/ttTeamCache";
import {
  runWasmOptimizeTeam,
  runWasmScoreTeam,
  type SimProgress,
} from "../lib/ttWasmClient";
import { APTITUDE_LETTERS, type Aptitudes, type Skill, type Veteran } from "../types";
import { UmaIcon } from "./UmaIcon";
import styles from "./TeamTrialsView.module.css";

const SUPPORT_BONUS_STORAGE_KEY = "uma-legacy:tt-support-bonus";

type BundledSkillEntry = {
  name?: string;
  category?: string;
  iconId?: number;
};

const BUNDLED_SKILLS = bundledSkillsRaw as Record<string, BundledSkillEntry>;

export type SimUiMode = "expected" | "ceiling";

export type TtUiConfig = {
  mode: SimUiMode;
  supportBonusPct: number;
  oppMargin: number;
  allowDupStyle: boolean;
  mood: SimMood;
  locks: TtLockSpec[];
};

function readSavedSupportBonus(): number {
  try {
    const raw = window.localStorage.getItem(SUPPORT_BONUS_STORAGE_KEY);
    if (raw !== null) {
      const parsed = Number(raw);
      if (Number.isFinite(parsed) && parsed >= 0) return parsed;
    }
  } catch {
    // ignore storage errors in private mode / tests
  }
  return 0;
}

function saveSupportBonus(value: number): void {
  try {
    window.localStorage.setItem(SUPPORT_BONUS_STORAGE_KEY, String(value));
  } catch {
    // ignore storage errors in private mode / tests
  }
}

export function parseInitialTtParams(search: string): TtUiConfig {
  const sp = new URLSearchParams(search);
  const mode: SimUiMode = sp.get("mode") === "ceiling" ? "ceiling" : "expected";
  const sbNum = Number(sp.get("supportBonus"));
  const supportBonusPct =
    Number.isFinite(sbNum) && sp.has("supportBonus")
      ? Math.max(0, sbNum)
      : readSavedSupportBonus();
  const omNum = Number(sp.get("oppMargin"));
  const oppMargin = Number.isFinite(omNum) && sp.has("oppMargin") ? Math.max(0, omNum) : 5000;
  const allowDupStyle = sp.get("allowDupStyle") !== "false";
  const mood: SimMood = Number(sp.get("mood")) === 5 ? 5 : 4;

  const locks: TtLockSpec[] = [];
  const lockRaw = sp.get("lock");
  if (lockRaw) {
    for (const part of lockRaw.split(",")) {
      const [tRaw, idRaw, stRaw] = part.trim().split(":");
      const track = tRaw?.toLowerCase() as TtTrack;
      const veteranId = Number(idRaw);
      if (!TT_TRACKS.includes(track) || !Number.isFinite(veteranId)) continue;
      const st = stRaw?.toLowerCase() as TtStyle | undefined;
      locks.push({ track, veteranId, style: st && TT_STYLES.includes(st) ? st : undefined });
    }
  }
  return { mode, supportBonusPct, oppMargin, allowDupStyle, mood, locks };
}

const DIST_APT_KEY: Record<TtTrack, keyof Aptitudes> = {
  sprint: "short",
  mile: "mile",
  medium: "middle",
  long: "long",
  dirt: "mile",
};

const STYLE_APT_KEY: Record<TtStyle, keyof Aptitudes> = {
  front: "nige",
  pace: "senko",
  late: "sashi",
  end: "oikomi",
};

function skillBadgeKind(sk: Skill): "unique" | "gold" | "white" {
  if (sk.id < 200000) return "unique";
  if (sk.id >= 100000000) return "gold";
  const iconId = BUNDLED_SKILLS[String(sk.id)]?.iconId ?? 0;
  if (iconId > 0 && iconId % 10 === 2) return "gold";
  return "white";
}

function fmtNum(n: number): string {
  return Math.round(n).toLocaleString();
}

function fmtPct(n: number): string {
  return `${Math.round(n * 10) / 10}%`;
}

type CandidateOption = {
  veteran: Veteran;
  style: TtStyle;
  surfaceApt: string;
  distApt: string;
  styleApt: string;
};

type Props = {
  rosterKey: string;
  veterans: Veteran[];
  config: TtUiConfig;
  onConfigChange: (next: TtUiConfig | ((prev: TtUiConfig) => TtUiConfig)) => void;
};

type SimRunState = {
  loading: boolean;
  progress: SimProgress | null;
  result: TeamSimResponse | null;
  requestKey: string | null;
  error: string | null;
};

export function TeamTrialsView({ veterans, rosterKey, config, onConfigChange }: Props) {
  const { mode, supportBonusPct, oppMargin, allowDupStyle, mood, locks } = config;
  const query = useMemo(() => {
    const params = new URLSearchParams(window.location.search);
    return JSON.stringify(["mode", "supportBonus", "oppMargin", "allowDupStyle", "mood", "lock"].map(k => params.get(k)));
  }, []);
  const [expandedCards, setExpandedCards] = useState<Record<string, boolean>>({});
  const [simState, setSimState] = useState<SimRunState>({
    loading: false,
    progress: null,
    result: null,
    requestKey: null,
    error: null,
  });

  const runSeqRef = useRef(0);
  const [optCache] = useState(() => new TeamResultCache(16, "tt-opt"));
  const [scoreCache] = useState(() => new TeamResultCache(24, "tt-score"));

  const vetById = useMemo(() => new Map(veterans.map((v) => [v.id, v])), [veterans]);

  const currentConfigKey = useMemo(
    () =>
      buildTtConfigKey(rosterKey, {
        mode,
        supportBonusPct,
        oppMargin,
        allowDupStyle,
        mood,
        locks,
      }),
    [rosterKey, mode, supportBonusPct, oppMargin, allowDupStyle, mood, locks],
  );

  const eligibleByTrack = useMemo(() => {
    const map = {} as Record<TtTrack, CandidateOption[]>;
    for (const track of TT_TRACKS) {
      const list: CandidateOption[] = [];
      const seen = new Set<string>();
      const charas = new Set<number>();

      const collect = (minApt: number) => {
        for (const v of veterans) {
          const surfVal = track === "dirt" ? v.aptitudes.dirt : v.aptitudes.turf;
          const distVal = v.aptitudes[DIST_APT_KEY[track]];
          if (surfVal < minApt || distVal < minApt) continue;
          for (const style of TT_STYLES) {
            const styleVal = v.aptitudes[STYLE_APT_KEY[style]];
            if (styleVal < minApt) continue;
            const key = `${v.id}:${style}`;
            if (seen.has(key)) continue;
            seen.add(key);
            charas.add(v.charaId);
            list.push({
              veteran: v,
              style,
              surfaceApt: APTITUDE_LETTERS[surfVal] ?? "?",
              distApt: APTITUDE_LETTERS[distVal] ?? "?",
              styleApt: APTITUDE_LETTERS[styleVal] ?? "?",
            });
          }
        }
      };

      collect(7);
      if (charas.size < 6) collect(6);
      if (charas.size < 4) collect(5);
      list.sort((a, b) => b.veteran.rankScore - a.veteran.rankScore);
      map[track] = list;
    }
    return map;
  }, [veterans]);

  const simResult = simState.result;
  const simIsStale = Boolean(simResult && simState.requestKey !== currentConfigKey);

  async function executeOptimize(overrideConfig?: TtUiConfig, resume = false) {
    const cfg = overrideConfig ?? config;
    const seq = ++runSeqRef.current;
    const reqKey = buildTtConfigKey(rosterKey, cfg);
    const session = new RunSession("tt", rosterKey, { cfg, query }, resume);
    const cached = optCache.get(reqKey);
    if (cached) {
      session.finish(cached);
      setSimState({
        loading: false,
        progress: null,
        result: cached,
        requestKey: reqKey,
        error: null,
      });
      return;
    }

    setSimState((prev) => ({
      ...prev,
      loading: true,
      progress: { stage: "loading", label: "Starting Team Trials race simulation…", pct: 3 },
      error: null,
    }));

    try {
      const res = await runWasmOptimizeTeam(
        {
          veterans: compactVeteransForSim(veterans),
          mode: cfg.mode,
          supportBonusPct: cfg.supportBonusPct,
          oppMargin: cfg.oppMargin,
          allowDupStyle: cfg.allowDupStyle,
          mood: cfg.mood,
          locks: cfg.locks,
        },
        (progress) => {
          if (runSeqRef.current === seq) {
            setSimState((prev) => ({ ...prev, progress }));
          }
        },
        session,
      );
      if (runSeqRef.current !== seq) return;
      session.finish(res);
      optCache.set(reqKey, res);
      scoreCache.set(
        buildTtSlotsKey(rosterKey, cfg, slotsFromSimResponse(res)),
        res,
      );
      setSimState({
        loading: false,
        progress: null,
        result: res,
        requestKey: reqKey,
        error: null,
      });
    } catch (err) {
      session.cancel();
      if (runSeqRef.current !== seq) return;
      setSimState((prev) => ({
        ...prev,
        loading: false,
        progress: null,
        error: err instanceof Error ? err.message : "Could not run Team Trials simulation.",
      }));
    }
  }

  async function executeScoreSlots(
    slots: Record<string, Array<{ veteranId: number; style: string; isAce: boolean }>>,
    nextConfig: TtUiConfig,
  ) {
    const seq = ++runSeqRef.current;
    const reqKey = buildTtConfigKey(rosterKey, nextConfig);
    const scoreKey = buildTtSlotsKey(rosterKey, nextConfig, slots);
    const session = new RunSession("tt", rosterKey, { cfg: nextConfig, query, slots });
    const cached = scoreCache.get(scoreKey);
    if (cached) {
      session.finish(cached);
      setSimState({
        loading: false,
        progress: null,
        result: cached,
        requestKey: reqKey,
        error: null,
      });
      return;
    }

    setSimState((prev) => ({
      ...prev,
      loading: true,
      progress: { stage: "verifying", label: "Scoring custom lineup across 50 matches…", pct: 60 },
      error: null,
    }));

    try {
      const res = await runWasmScoreTeam({
        veterans: compactVeteransForSim(veterans),
        slots,
        matches: 50,
        supportBonusPct: nextConfig.supportBonusPct,
        oppMargin: nextConfig.oppMargin,
        mood: nextConfig.mood,
      });
      if (runSeqRef.current !== seq) return;
      session.finish(res);
      scoreCache.set(scoreKey, res);
      scoreCache.set(
        buildTtSlotsKey(rosterKey, nextConfig, slotsFromSimResponse(res)),
        res,
      );
      setSimState({
        loading: false,
        progress: null,
        result: res,
        requestKey: reqKey,
        error: null,
      });
    } catch (err) {
      session.cancel();
      if (runSeqRef.current !== seq) return;
      setSimState((prev) => ({
        ...prev,
        loading: false,
        progress: null,
        error: err instanceof Error ? err.message : "Failed to score custom lineup.",
      }));
    }
  }

  // App keys this view by the roster fingerprint. Defer until StrictMode's
  // mount/cleanup cycle finishes so only one resume dispatches worker jobs.
  useEffect(() => {
    const seq = ++runSeqRef.current;
    queueMicrotask(() => {
      if (runSeqRef.current !== seq) return;
      type Snapshot = { cfg: TtUiConfig; query: string; slots?: Parameters<typeof executeScoreSlots>[0] };
      const saved = readRun<Snapshot, TeamSimResponse>("tt", rosterKey);
      if (!saved?.config.cfg) return;
      const { cfg, slots } = saved.config;
      const requestKey = buildTtConfigKey(rosterKey, cfg);
      if (saved.config.query !== query && currentConfigKey !== requestKey) return;
      onConfigChange(cfg);
      if (saved.result) {
        if (!slots) optCache.set(requestKey, saved.result);
        scoreCache.set(buildTtSlotsKey(rosterKey, cfg, slotsFromSimResponse(saved.result)), saved.result);
        setSimState({ loading: false, progress: null, error: null, result: saved.result, requestKey });
      } else if (slots) {
        void executeScoreSlots(slots, cfg);
      } else {
        void executeOptimize(cfg, true);
      }
    });
    return () => { runSeqRef.current++; };
  }, [rosterKey]);

  function toggleExpand(key: string) {
    setExpandedCards((prev) => ({ ...prev, [key]: !prev[key] }));
  }

  function currentSlotsRecord() {
    return simResult ? slotsFromSimResponse(simResult) : {};
  }

  function handleClearAllSwaps() {
    const nextConfig: TtUiConfig = { ...config, locks: [] };
    onConfigChange(nextConfig);
    const baseKey = buildTtConfigKey(rosterKey, nextConfig);
    const cachedBase = optCache.get(baseKey);
    if (cachedBase) {
      new RunSession("tt", rosterKey, { cfg: nextConfig, query }).finish(cachedBase);
      runSeqRef.current += 1;
      setSimState({
        loading: false,
        progress: null,
        result: cachedBase,
        requestKey: baseKey,
        error: null,
      });
    }
  }

  function handleSwapLock(track: TtTrack, oldVetId: number, idx: number, encodedVal: string) {
    if (!encodedVal) {
      const nextLocks = config.locks.filter((l) => !(l.track === track && l.veteranId === oldVetId));
      const nextConfig: TtUiConfig = { ...config, locks: nextLocks };
      onConfigChange(nextConfig);

      const baseKey = buildTtConfigKey(rosterKey, { ...nextConfig, locks: [] });
      const cachedBase = optCache.get(baseKey);
      if (nextLocks.length === 0 && cachedBase) {
        new RunSession("tt", rosterKey, { cfg: nextConfig, query }).finish(cachedBase);
        runSeqRef.current += 1;
        setSimState({
          loading: false,
          progress: null,
          result: cachedBase,
          requestKey: baseKey,
          error: null,
        });
        return;
      }

      const baseRunner = cachedBase?.tracks[track]?.runners[idx];
      if (simResult && baseRunner) {
        const slots = currentSlotsRecord();
        const usedElsewhere = TT_TRACKS.some(
          (t) => t !== track && (slots[t] ?? []).some((s) => vetById.get(s.veteranId)?.charaId === baseRunner.charaId),
        );
        const trackSlots = slots[track] ?? [];
        const dupOnTrack = trackSlots.some(
          (s, i) => i !== idx && vetById.get(s.veteranId)?.charaId === baseRunner.charaId,
        );
        if (!usedElsewhere && !dupOnTrack && trackSlots[idx]) {
          trackSlots[idx] = {
            veteranId: baseRunner.id,
            style: baseRunner.style,
            isAce: trackSlots[idx].isAce,
          };
          slots[track] = trackSlots;
          void executeScoreSlots(slots, nextConfig);
        }
      }
      return;
    }
    const [idStr, styleStr] = encodedVal.split(":");
    const nextId = Number(idStr);
    const style = styleStr as TtStyle | undefined;
    if (!Number.isFinite(nextId)) return;

    const cleanedLocks = config.locks.filter(
      (l) => l.veteranId !== nextId && !(l.track === track && l.veteranId === oldVetId),
    );
    const nextConfig: TtUiConfig = {
      ...config,
      locks: [
        ...cleanedLocks,
        { track, veteranId: nextId, style: style && TT_STYLES.includes(style) ? style : undefined },
      ],
    };
    onConfigChange(nextConfig);

    if (simResult) {
      const slots = currentSlotsRecord();
      const trackSlots = slots[track] ?? [];
      if (trackSlots[idx]) {
        trackSlots[idx] = {
          veteranId: nextId,
          style: style && TT_STYLES.includes(style) ? style : trackSlots[idx].style,
          isAce: trackSlots[idx].isAce,
        };
      }
      slots[track] = trackSlots;
      void executeScoreSlots(slots, nextConfig);
    }
  }

  function renderSimCard(track: TtTrack, runner: SimRunnerStats, idx: number) {
    const v = vetById.get(runner.id);
    const cardKey = `${track}:${runner.id}:${idx}`;
    const isOpen = Boolean(expandedCards[cardKey]);
    const isLocked = locks.some((l) => l.track === track && l.veteranId === runner.id);
    const lockedVal = isLocked ? `${runner.id}:${runner.style}` : "";
    const candidates = eligibleByTrack[track];

    const surfLetter = v
      ? APTITUDE_LETTERS[track === "dirt" ? v.aptitudes.dirt : v.aptitudes.turf] ?? "?"
      : null;
    const distLetter = v ? APTITUDE_LETTERS[v.aptitudes[DIST_APT_KEY[track]]] ?? "?" : null;
    const styleLetter = v ? APTITUDE_LETTERS[v.aptitudes[STYLE_APT_KEY[runner.style]]] ?? "?" : null;
    const goldCount = v ? v.skills.filter((sk) => skillBadgeKind(sk) === "gold").length : 0;

    return (
      <article
        key={cardKey}
        className={`${styles.card} ${runner.isAce ? styles.aceCard : ""}`}
      >
        <div className={styles.cardTop}>
          <span className={styles.rating} title="In-game evaluation rating (rankScore)">
            {fmtNum(runner.rankScore)} <small className={styles.ratingLabel}>RTG</small>
          </span>
          <div className={styles.badges}>
            {runner.isAce ? <span className={styles.aceBadge}>★ ACE</span> : null}
            {isLocked ? <span className={styles.lockBadge}>SWAPPED</span> : null}
          </div>
        </div>

        <div className={styles.identity}>
          <UmaIcon cardId={v?.cardId ?? runner.charaId * 100 + 1} name={runner.name} size="sm" />
          <div className={styles.nameCol}>
            <div className={styles.name}>{runner.name}</div>
            <div className={styles.title}>{runner.title}</div>
          </div>
        </div>

        <div className={styles.metaRow}>
          <span className={styles.stylePill}>
            {TT_STYLE_LABELS[runner.style] ?? runner.style}
            {styleLetter ? ` (${styleLetter})` : ""}
          </span>
          {surfLetter && distLetter ? (
            <span className={styles.aptText}>
              Surf {surfLetter} · Dist {distLetter}
            </span>
          ) : null}
          {v ? <span className={styles.goldPill}>{goldCount}G</span> : null}
        </div>

        {v ? (
          <div className={styles.statGrid}>
            <span>Spd {v.speed}</span>
            <span>Sta {v.stamina}</span>
            <span>Pow {v.power}</span>
            <span>Wit {v.wit}</span>
          </div>
        ) : null}

        <div className={styles.evBox}>
          <div className={styles.evTotalRow}>
            <span>Avg Points{runner.isAce ? " (Ace)" : ""}</span>
            <strong>{fmtNum(runner.avgIndivPts)}</strong>
          </div>
          <div className={styles.evRow}>
            <span>Skill: <strong>{fmtNum(runner.avgSkillPts)}</strong></span>
            <span>Finish: <strong>#{runner.avgFinish.toFixed(1)}</strong></span>
          </div>
          <div className={styles.evRow}>
            <span>Top-3: <strong>{fmtPct(runner.top3Pct)}</strong></span>
            <span>Rush: <strong>{fmtPct(runner.rushPct)}</strong></span>
          </div>
        </div>

        <div className={styles.cardActions}>
          {v ? (
            <button
              type="button"
              className={styles.skillsBtn}
              onClick={() => toggleExpand(cardKey)}
            >
              {isOpen ? "▴" : "▾"} Skills ({v.skills.length})
            </button>
          ) : <span />}

          <select
            className={styles.swapSelect}
            aria-label={`Swap ${runner.name} on ${TT_TRACK_LABELS[track]}`}
            value={lockedVal}
            disabled={simState.loading}
            onChange={(e) => handleSwapLock(track, runner.id, idx, e.target.value)}
          >
            <option value="">{isLocked ? "Clear swap" : "Swap…"}</option>
            {candidates.map((cand) => {
              const optVal = `${cand.veteran.id}:${cand.style}`;
              return (
                <option key={optVal} value={optVal}>
                  {fmtNum(cand.veteran.rankScore)} RTG · {cand.veteran.name} ({TT_STYLE_LABELS[cand.style]})
                </option>
              );
            })}
          </select>
        </div>

        {isOpen && v ? (
          <ul className={styles.skillList}>
            {v.skills.map((sk) => {
              const kind = skillBadgeKind(sk);
              return (
                <li key={`${sk.id}-${sk.name}`} className={styles.skillItem}>
                  <span className={styles.skillName}>
                    {kind === "gold" ? "★ " : kind === "unique" ? "◆ " : ""}
                    {sk.name}
                  </span>
                  <span className={styles.skillMeta}>Lv.{sk.level}</span>
                </li>
              );
            })}
          </ul>
        ) : null}
      </article>
    );
  }

  return (
    <section className={styles.wrap}>
      <div className={styles.controls}>
        <div className={styles.controlGroup}>
          <span className={styles.label}>Mode</span>
          <div className={styles.seg} role="radiogroup" aria-label="Optimization mode">
            {(
              [
                ["expected", "Expected Score"],
                ["ceiling", "High-Roll Ceiling"],
              ] as [SimUiMode, string][]
            ).map(([m, lbl]) => (
              <button
                key={m}
                type="button"
                className={`${styles.segBtn} ${mode === m ? styles.segOn : ""}`}
                title={
                  m === "expected"
                    ? "Picks the 15-Uma team with the highest average match score"
                    : "Picks the 15-Uma team with the highest top-10% high-roll score"
                }
                onClick={() => onConfigChange((prev) => ({ ...prev, mode: m }))}
              >
                {lbl}
              </button>
            ))}
          </div>
        </div>

        <div className={styles.controlGroup}>
          <span className={styles.label}>Mood</span>
          <div className={styles.seg} role="radiogroup" aria-label="Runner mood">
            {(
              [
                [4, "Good (4)"],
                [5, "Great · Parfait (5)"],
              ] as [SimMood, string][]
            ).map(([mVal, lbl]) => (
              <button
                key={mVal}
                type="button"
                className={`${styles.segBtn} ${mood === mVal ? styles.segOn : ""}`}
                onClick={() => onConfigChange((prev) => ({ ...prev, mood: mVal }))}
              >
                {lbl}
              </button>
            ))}
          </div>
        </div>

        <label className={styles.inputGroup}>
          <span className={styles.label}>Support Bonus %</span>
          <input
            type="number"
            min={0}
            max={100}
            step={1}
            placeholder="0"
            value={supportBonusPct === 0 ? "" : supportBonusPct}
            onFocus={(e) => e.currentTarget.select()}
            onChange={(e) => {
              const raw = e.target.value.trim();
              const parsed = raw === "" ? 0 : Math.min(100, Math.max(0, Number(raw) || 0));
              saveSupportBonus(parsed);
              onConfigChange((prev) => ({
                ...prev,
                supportBonusPct: parsed,
              }));
            }}
            className={styles.numInput}
          />
        </label>

        <label className={styles.inputGroup}>
          <span className={styles.label}>Opp Margin</span>
          <select
            className={styles.selectInput}
            value={oppMargin}
            onChange={(e) =>
              onConfigChange((prev) => ({ ...prev, oppMargin: Number(e.target.value) }))
            }
          >
            <option value={0}>+0k</option>
            <option value={5000}>+5k</option>
            <option value={10000}>+10k</option>
            <option value={15000}>+15k</option>
          </select>
        </label>

        <label className={styles.checkGroup}>
          <input
            type="checkbox"
            checked={!allowDupStyle}
            onChange={(e) =>
              onConfigChange((prev) => ({ ...prev, allowDupStyle: !e.target.checked }))
            }
          />
          <span>Strict 3 styles/track</span>
        </label>

        <div className={styles.simActions}>
          <button
            type="button"
            className={styles.simBtn}
            disabled={simState.loading || veterans.length === 0}
            onClick={() => void executeOptimize()}
          >
            {simState.loading ? (
              <>
                <span className={styles.spinner} aria-hidden="true" />
                Optimizing…
              </>
            ) : simResult ? (
              "Re-optimize Team"
            ) : (
              "Optimize Team"
            )}
          </button>

          {simResult ? (
            <button
              type="button"
              className={styles.ghostActionBtn}
              disabled={simState.loading}
              onClick={() => void executeScoreSlots(currentSlotsRecord(), config)}
            >
              Score Current Lineup
            </button>
          ) : null}
        </div>

        {locks.length > 0 ? (
          <button
            type="button"
            className={styles.resetBtn}
            disabled={simState.loading}
            onClick={handleClearAllSwaps}
          >
            Clear Swaps ({locks.length})
          </button>
        ) : null}
      </div>

      {simState.loading && simState.progress ? (
        <div className={styles.progressBox} role="status" aria-live="polite">
          <div className={styles.progressHeader}>
            <span>{simState.progress.label}</span>
            <strong>{simState.progress.pct}%</strong>
          </div>
          <div className={styles.progressTrack}>
            <div
              className={styles.progressFill}
              style={{ width: `${Math.max(0, Math.min(100, simState.progress.pct))}%` }}
            />
          </div>
        </div>
      ) : null}

      {simState.error ? (
        <div className={styles.unknownBanner}>
          <strong>Something went wrong:</strong> {simState.error}
        </div>
      ) : null}

      {simResult ? (
        <>
          {simIsStale && !simState.loading ? (
            <div className={`${styles.simBanner} ${styles.simStaleBanner}`}>
              <span>
                <strong>Settings or swaps updated</strong> — click <strong>Re-optimize Team</strong> or{" "}
                <strong>Score Current Lineup</strong> to apply across 50 simulated matches.
              </span>
              <button
                type="button"
                className={styles.simBannerBtn}
                onClick={() => void executeOptimize()}
              >
                Re-optimize Team
              </button>
            </div>
          ) : null}

          <div className={styles.kpis}>
            <div className={styles.kpi}>
              <span className={styles.kpiLabel}>Mean Score</span>
              <strong className={styles.kpiVal}>{fmtNum(simResult.meanScore)}</strong>
            </div>
            <div className={styles.kpi}>
              <span className={styles.kpiLabel}>P90 Ceiling</span>
              <strong className={styles.kpiVal}>{fmtNum(simResult.p90Score)}</strong>
            </div>
            <div className={styles.kpi}>
              <span className={styles.kpiLabel}>Max Roll</span>
              <strong className={styles.kpiVal}>{fmtNum(simResult.maxScore)}</strong>
            </div>
            <div className={styles.kpi}>
              <span className={styles.kpiLabel}>Total Rating (Avg)</span>
              <strong className={styles.kpiVal}>
                {fmtNum(simResult.totalRating)} <small>({fmtNum(simResult.avgRating)})</small>
              </strong>
            </div>
            <div className={styles.kpi}>
              <span className={styles.kpiLabel}>Opponent Bonus</span>
              <strong className={styles.kpiVal}>+{simResult.opponentBonusPct}%</strong>
            </div>
            <div className={styles.kpi}>
              <span className={styles.kpiLabel}>Distinct Styles</span>
              <strong className={styles.kpiVal}>
                {simResult.distinctStyles} /{" "}
                {Object.values(simResult.tracks).reduce((s, tr) => s + (tr?.runners.length ?? 0), 0) || 15}
              </strong>
            </div>
          </div>

          {simResult.warnings.length > 0 ? (
            <div className={styles.unknownBanner}>
              <strong>Notes:</strong> {simResult.warnings.join(" · ")}
            </div>
          ) : null}

          <div className={styles.board}>
            {TT_TRACKS.map((track) => {
              const tr = simResult.tracks[track];
              return (
                <div key={track} className={styles.column}>
                  <div className={styles.colHeader}>
                    <strong>{TT_TRACK_LABELS[track]}</strong>
                    {tr ? (
                      <span
                        title={`Rating sum: ${fmtNum(tr.trackRating)} · Avg Base Score: ${fmtNum(tr.avgBaseScore)} · Avg Skill Pts: ${fmtNum(tr.avgSkillPts)}`}
                      >
                        Win {fmtPct(tr.winPct)} · Trio {fmtPct(tr.trioPct)} · Top5 {fmtPct(tr.top5AllPct)}
                      </span>
                    ) : (
                      <span>No runners</span>
                    )}
                  </div>
                  <div className={styles.colCards}>
                    {!tr || tr.runners.length === 0 ? (
                      <p className={styles.emptyCol}>No eligible A/S runners found.</p>
                    ) : (
                      tr.runners.map((r, idx) => renderSimCard(track, r, idx))
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </>
      ) : !simState.loading ? (
        <div className={styles.emptyCol}>
          Pick your settings above, then click <strong>Optimize Team</strong> to find your best 15-Uma lineup.{" "}
          <button
            type="button"
            className={styles.simBtn}
            disabled={veterans.length === 0}
            onClick={() => void executeOptimize()}
          >
            Optimize Team
          </button>
        </div>
      ) : null}
    </section>
  );
}
