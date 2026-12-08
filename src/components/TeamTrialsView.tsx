import { useMemo, useRef, useState } from "react";
import {
  evaluateRunnerForSlot,
  optimizeTeamTrials,
  TT_STYLE_LABELS,
  TT_STYLES,
  TT_TRACK_LABELS,
  TT_TRACKS,
  type CalibrationBundle,
  type TtLockSpec,
  type TtMode,
  type TtSlotAssignment,
  type TtStatsWeight,
  type TtStyle,
  type TtTrack,
} from "../lib/teamTrials";
import {
  callSimOptimize,
  callSimScore,
  compactVeteransForSim,
  type SimMood,
  type SimRunnerStats,
  type SimSlotInput,
  type TeamSimResponse,
} from "../lib/ttSim";
import type { Veteran } from "../types";
import { UmaIcon } from "./UmaIcon";
import styles from "./TeamTrialsView.module.css";

const SUPPORT_BONUS_STORAGE_KEY = "uma-legacy:tt-support-bonus";

export type TtUiConfig = {
  mode: TtMode;
  statsWeight: TtStatsWeight;
  supportBonusPct: number;
  oppMargin: number;
  allowDupStyle: boolean;
  mood: SimMood;
  locks: TtLockSpec[];
};

export type TtCalibrationStatus = "idle" | "loading" | "ready" | "fallback";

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
  const modeRaw = sp.get("mode");
  const mode: TtMode =
    modeRaw === "ceiling" || modeRaw === "skills_only" || modeRaw === "expected"
      ? modeRaw
      : "expected";
  const swRaw = sp.get("statsWeight");
  const statsWeight: TtStatsWeight =
    swRaw === "skills_only" || swRaw === "balanced" ? swRaw : "balanced";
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
  return { mode, statsWeight, supportBonusPct, oppMargin, allowDupStyle, mood, locks };
}

type Props = {
  veterans: Veteran[];
  calibration: CalibrationBundle;
  calStatus: TtCalibrationStatus;
  config: TtUiConfig;
  simApiUrl?: string | null;
  onConfigChange: (next: TtUiConfig | ((prev: TtUiConfig) => TtUiConfig)) => void;
};

type SimViewState = {
  loading: boolean;
  action: "optimize" | "score" | null;
  result: TeamSimResponse | null;
  requestKey: string | null;
  error: string | null;
};

function fmtNum(n: number): string {
  return Math.round(n).toLocaleString();
}

function fmtPct(n: number): string {
  return `${Math.round(n * 10) / 10}%`;
}

function fmtDate(iso: string | null): string {
  if (!iso) return "Bundled fallback";
  return iso.slice(0, 10);
}

export function TeamTrialsView({
  veterans,
  calibration,
  calStatus,
  config,
  simApiUrl,
  onConfigChange,
}: Props) {
  const { mode, statsWeight, supportBonusPct, oppMargin, allowDupStyle, mood, locks } = config;
  const [expandedCards, setExpandedCards] = useState<Record<string, boolean>>({});
  const [simState, setSimState] = useState<SimViewState>({
    loading: false,
    action: null,
    result: null,
    requestKey: null,
    error: null,
  });
  const simAbortRef = useRef<AbortController | null>(null);

  const vetById = useMemo(() => new Map(veterans.map((v) => [v.id, v])), [veterans]);

  const result = useMemo(
    () =>
      optimizeTeamTrials(veterans, calibration, {
        mode,
        statsWeight,
        supportBonusPct,
        oppMargin,
        allowDupStyle,
        locks,
      }),
    [veterans, calibration, mode, statsWeight, supportBonusPct, oppMargin, allowDupStyle, locks],
  );

  const currentConfigKey = useMemo(
    () =>
      JSON.stringify({
        mode,
        statsWeight,
        supportBonusPct,
        oppMargin,
        allowDupStyle,
        mood,
        locks,
        count: veterans.length,
        headId: veterans[0]?.id ?? null,
      }),
    [mode, statsWeight, supportBonusPct, oppMargin, allowDupStyle, mood, locks, veterans],
  );

  const activeSim = simState.result;
  const simIsStale = Boolean(activeSim && simState.requestKey !== currentConfigKey);

  function toggleExpand(key: string) {
    setExpandedCards((prev) => ({ ...prev, [key]: !prev[key] }));
  }

  function handleSwapLock(track: TtTrack, oldVetId: number, encodedVal: string) {
    if (!encodedVal) {
      onConfigChange((prev) => ({
        ...prev,
        locks: prev.locks.filter((l) => !(l.track === track && l.veteranId === oldVetId)),
      }));
      return;
    }
    const [idStr, styleStr] = encodedVal.split(":");
    const nextId = Number(idStr);
    const style = styleStr as TtStyle | undefined;
    if (!Number.isFinite(nextId)) return;
    onConfigChange((prev) => {
      const cleaned = prev.locks.filter(
        (l) => l.veteranId !== nextId && !(l.track === track && l.veteranId === oldVetId),
      );
      return {
        ...prev,
        locks: [
          ...cleaned,
          { track, veteranId: nextId, style: style && TT_STYLES.includes(style) ? style : undefined },
        ],
      };
    });
  }

  async function runExactSim(action: "optimize" | "score") {
    if (!simApiUrl || simState.loading) return;
    simAbortRef.current?.abort();
    const controller = new AbortController();
    simAbortRef.current = controller;
    const keyAtStart = currentConfigKey;

    setSimState((prev) => ({ ...prev, loading: true, action, error: null }));

    try {
      const compact = compactVeteransForSim(veterans);
      let simRes: TeamSimResponse;

      if (action === "optimize") {
        simRes = await callSimOptimize(
          simApiUrl,
          {
            veterans: compact,
            mode: mode === "ceiling" ? "ceiling" : "expected",
            supportBonusPct,
            oppMargin,
            allowDupStyle,
            mood,
            locks,
          },
          { signal: controller.signal },
        );
      } else {
        const slots: Partial<Record<TtTrack, SimSlotInput[]>> = {};
        for (const t of TT_TRACKS) {
          slots[t] = result.tracks[t].runners.map((r) => ({
            veteranId: r.veteran.id,
            style: r.style,
            isAce: r.isAce,
          }));
        }
        simRes = await callSimScore(
          simApiUrl,
          {
            veterans: compact,
            slots,
            matches: 60,
            supportBonusPct,
            oppMargin,
            mood,
          },
          { signal: controller.signal },
        );
      }

      if (!controller.signal.aborted) {
        setSimState({
          loading: false,
          action: null,
          result: simRes,
          requestKey: keyAtStart,
          error: null,
        });
      }
    } catch (err) {
      if (controller.signal.aborted) return;
      const msg = err instanceof Error ? err.message : "Exact simulation failed.";
      setSimState((prev) => ({
        loading: false,
        action: null,
        result: prev.result,
        requestKey: prev.requestKey,
        error: `Exact simulator unavailable (${msg}) — showing instant heuristic estimate.`,
      }));
    }
  }

  function clearSimResult() {
    simAbortRef.current?.abort();
    setSimState({
      loading: false,
      action: null,
      result: null,
      requestKey: null,
      error: null,
    });
  }

  function renderHeuristicCard(track: TtTrack, runner: TtSlotAssignment, idx: number) {
    const v = runner.veteran;
    const cardKey = `${track}:${v.id}:${idx}`;
    const isOpen = Boolean(expandedCards[cardKey]);
    const baseAlts = result.tracks[track].alternatives;
    const lockedVal = runner.locked ? `${v.id}:${runner.style}` : "";
    const altOptions =
      runner.locked &&
      !baseAlts.some((alt) => alt.veteran.id === v.id && alt.style === runner.style)
        ? [runner, ...baseAlts]
        : baseAlts;

    const runnerTotalEv = runner.indivBaseScore * (runner.isAce ? 1.1 : 1);
    const evBreakdownTitle = [
      `Skill EV: ${fmtNum(runner.skillEv)}`,
      `Place EV: ${fmtNum(runner.placementEv)}`,
      `Strong Start EV: ${fmtNum(runner.strongStartEv)}`,
      `Rush Penalty: ${fmtNum(runner.rushPenaltyEv)}`,
      ...(runner.isAce ? [`Ace (+10%): +${fmtNum(runner.indivBaseScore * 0.1)}`] : []),
      ...(mode !== "skills_only"
        ? [`Est. Match Contribution (${result.totalMultiplier}x): ~${fmtNum(runnerTotalEv * result.totalMultiplier)}`]
        : []),
    ].join(" · ");

    return (
      <article
        key={cardKey}
        className={`${styles.card} ${runner.isAce ? styles.aceCard : ""}`}
      >
        <div className={styles.cardTop}>
          <span className={styles.rating} title="In-game evaluation rating (rankScore)">
            {fmtNum(v.rankScore)} <small className={styles.ratingLabel}>RTG</small>
          </span>
          <div className={styles.badges}>
            {runner.isAce ? <span className={styles.aceBadge}>★ ACE</span> : null}
            {runner.locked ? <span className={styles.lockBadge}>LOCKED</span> : null}
            {runner.lowStamina ? (
              <span
                className={styles.warnBadge}
                title={`Full-spurt survival: ${Math.round(runner.staminaSurvivalRate * 100)}% of tracks (up to ${runner.maxSurvivedDistance}m; avg req ~${runner.avgRequiredStamina} Sta)`}
              >
                Low Sta ({Math.round(runner.staminaSurvivalRate * 100)}%)
              </span>
            ) : null}
            {runner.unknownSkillCount > 0 ? (
              <span
                className={styles.estBadge}
                title={`Uncalibrated skills (estimated): ${runner.unknownSkillNames.join(", ")}`}
              >
                ~Est. {runner.unknownSkillCount}
              </span>
            ) : null}
          </div>
        </div>

        <div className={styles.identity}>
          <UmaIcon cardId={v.cardId} name={v.name} size="sm" />
          <div className={styles.nameCol}>
            <div className={styles.name}>{v.name}</div>
            <div className={styles.title}>{v.title}</div>
          </div>
        </div>

        <div className={styles.metaRow}>
          <span className={styles.stylePill}>
            {TT_STYLE_LABELS[runner.style]} ({runner.styleApt})
          </span>
          <span className={styles.aptText}>
            Surf {runner.surfaceApt} · Dist {runner.distanceApt}
          </span>
          <span className={styles.goldPill}>{runner.activeGoldCount}G</span>
        </div>

        <div className={styles.statGrid}>
          <span>Spd {v.speed}</span>
          <span className={runner.lowStamina ? styles.staLow : undefined}>
            Sta {v.stamina} ({Math.round(runner.staminaSurvivalRate * 100)}%
            {runner.maxSurvivedDistance > 0 && runner.staminaSurvivalRate < 0.99
              ? ` ≤${runner.maxSurvivedDistance}m`
              : ""}
            )
          </span>
          <span>Pow {v.power}</span>
          <span>Wit {v.wit}</span>
        </div>

        <div className={styles.evBox} title={evBreakdownTitle}>
          <div className={styles.evTotalRow}>
            <span>Total EV{runner.isAce ? " (Ace)" : ""}</span>
            <strong>{fmtNum(runnerTotalEv)}</strong>
          </div>
          <div className={styles.evRow}>
            <span>Skill: <strong>{fmtNum(runner.skillEv)}</strong></span>
            <span>Place: <strong>{fmtNum(runner.placementEv)}</strong></span>
          </div>
        </div>

        <div className={styles.cardActions}>
          <button
            type="button"
            className={styles.skillsBtn}
            onClick={() => toggleExpand(cardKey)}
          >
            {isOpen ? "▴" : "▾"} Skills ({runner.skills.length}
            {runner.deadSkillCount > 0 ? ` · ${runner.deadSkillCount} dead` : ""})
          </button>

          <select
            className={styles.swapSelect}
            aria-label={`Swap ${v.name} on ${TT_TRACK_LABELS[track]}`}
            value={lockedVal}
            onChange={(e) => handleSwapLock(track, v.id, e.target.value)}
          >
            <option value="">{runner.locked ? "Unlock" : "Swap / Lock…"}</option>
            {altOptions.map((alt) => {
              const optVal = `${alt.veteran.id}:${alt.style}`;
              return (
                <option key={optVal} value={optVal}>
                  {fmtNum(alt.indivBaseScore)} EV · {alt.veteran.name} ({TT_STYLE_LABELS[alt.style]})
                </option>
              );
            })}
          </select>
        </div>

        {isOpen ? (
          <ul className={styles.skillList}>
            {runner.skills.map((sk) => (
              <li
                key={`${sk.id}-${sk.name}`}
                className={`${styles.skillItem} ${
                  sk.status === "dead"
                    ? styles.skillDead
                    : sk.status === "estimated"
                      ? styles.skillEst
                      : ""
                }`}
                title={sk.note}
              >
                <span className={styles.skillName}>
                  {sk.kind === "gold" || sk.kind === "evo" ? "★ " : sk.kind === "unique" ? "◆ " : ""}
                  {sk.name}
                </span>
                <span className={styles.skillMeta}>
                  {sk.status === "dead"
                    ? "0% Dead"
                    : `${Math.round(sk.effectiveRate * 100)}% · +${Math.round(sk.expectedPoints)}`}
                  {sk.status === "estimated" ? " ~Est." : ""}
                </span>
              </li>
            ))}
          </ul>
        ) : null}
      </article>
    );
  }

  function renderSimCard(track: TtTrack, runner: SimRunnerStats, idx: number) {
    const v = vetById.get(runner.id);
    const cardKey = `sim:${track}:${runner.id}:${idx}`;
    const isOpen = Boolean(expandedCards[cardKey]);
    const isLocked = locks.some((l) => l.track === track && l.veteranId === runner.id);
    const evalInfo = v
      ? evaluateRunnerForSlot(v, track, runner.style, calibration, { mode, statsWeight })
      : null;
    const baseAlts = result.tracks[track].alternatives;
    const lockedVal = isLocked ? `${runner.id}:${runner.style}` : "";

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
            {isLocked ? <span className={styles.lockBadge}>LOCKED</span> : null}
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
            {evalInfo ? ` (${evalInfo.styleApt})` : ""}
          </span>
          {evalInfo ? (
            <span className={styles.aptText}>
              Surf {evalInfo.surfaceApt} · Dist {evalInfo.distanceApt}
            </span>
          ) : null}
          {evalInfo ? <span className={styles.goldPill}>{evalInfo.activeGoldCount}G</span> : null}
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
            <span>Avg Points</span>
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
          {evalInfo ? (
            <button
              type="button"
              className={styles.skillsBtn}
              onClick={() => toggleExpand(cardKey)}
            >
              {isOpen ? "▴" : "▾"} Skills ({evalInfo.skills.length})
            </button>
          ) : <span />}

          <select
            className={styles.swapSelect}
            aria-label={`Swap ${runner.name} on ${TT_TRACK_LABELS[track]}`}
            value={lockedVal}
            onChange={(e) => handleSwapLock(track, runner.id, e.target.value)}
          >
            <option value="">{isLocked ? "Unlock" : "Swap / Lock…"}</option>
            {baseAlts.map((alt) => {
              const optVal = `${alt.veteran.id}:${alt.style}`;
              return (
                <option key={optVal} value={optVal}>
                  {fmtNum(alt.indivBaseScore)} EV · {alt.veteran.name} ({TT_STYLE_LABELS[alt.style]})
                </option>
              );
            })}
          </select>
        </div>

        {isOpen && evalInfo ? (
          <ul className={styles.skillList}>
            {evalInfo.skills.map((sk) => (
              <li
                key={`${sk.id}-${sk.name}`}
                className={`${styles.skillItem} ${
                  sk.status === "dead"
                    ? styles.skillDead
                    : sk.status === "estimated"
                      ? styles.skillEst
                      : ""
                }`}
                title={sk.note}
              >
                <span className={styles.skillName}>
                  {sk.kind === "gold" || sk.kind === "evo" ? "★ " : sk.kind === "unique" ? "◆ " : ""}
                  {sk.name}
                </span>
                <span className={styles.skillMeta}>
                  {sk.status === "dead"
                    ? "0% Dead"
                    : `${Math.round(sk.effectiveRate * 100)}% · +${Math.round(sk.expectedPoints)}`}
                </span>
              </li>
            ))}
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
                ["skills_only", "Pure Skill EV"],
              ] as [TtMode, string][]
            ).map(([m, lbl]) => (
              <button
                key={m}
                type="button"
                className={`${styles.segBtn} ${mode === m ? styles.segOn : ""}`}
                onClick={() => onConfigChange((prev) => ({ ...prev, mode: m }))}
              >
                {lbl}
              </button>
            ))}
          </div>
        </div>

        <div className={styles.controlGroup}>
          <span className={styles.label}>Stats</span>
          <div className={styles.seg}>
            {(
              [
                ["balanced", "Balanced"],
                ["skills_only", "Skills Only"],
              ] as [TtStatsWeight, string][]
            ).map(([w, lbl]) => (
              <button
                key={w}
                type="button"
                className={`${styles.segBtn} ${statsWeight === w ? styles.segOn : ""}`}
                onClick={() => onConfigChange((prev) => ({ ...prev, statsWeight: w }))}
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
            value={supportBonusPct}
            onChange={(e) => {
              const nextVal = Math.max(0, Number(e.target.value) || 0);
              saveSupportBonus(nextVal);
              onConfigChange((prev) => ({
                ...prev,
                supportBonusPct: nextVal,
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
            disabled={!simApiUrl || simState.loading}
            title={
              simApiUrl
                ? "Run frame-exact 12-runner Team Trials race simulation (~3–6s)"
                : "Simulator endpoint unavailable (load via ?data= sync URL or set VITE_SIM_API_URL)"
            }
            onClick={() => void runExactSim("optimize")}
          >
            {simState.loading && simState.action === "optimize" ? (
              <>
                <span className={styles.spinner} aria-hidden="true" />
                Simulating…
              </>
            ) : activeSim && simIsStale ? (
              "Re-simulate"
            ) : (
              "Simulate Exact"
            )}
          </button>

          <button
            type="button"
            className={styles.ghostActionBtn}
            disabled={!simApiUrl || simState.loading}
            title={
              simApiUrl
                ? "Score the current 15-Uma heuristic/locked lineup across 60 simulated matches"
                : "Simulator endpoint unavailable"
            }
            onClick={() => void runExactSim("score")}
          >
            {simState.loading && simState.action === "score" ? "Scoring…" : "Score Current Locks"}
          </button>

          {activeSim ? (
            <button
              type="button"
              className={styles.ghostActionBtn}
              disabled={simState.loading}
              onClick={clearSimResult}
            >
              Heuristic View
            </button>
          ) : null}
        </div>

        {locks.length > 0 ? (
          <button
            type="button"
            className={styles.resetBtn}
            onClick={() => onConfigChange((prev) => ({ ...prev, locks: [] }))}
          >
            Clear Locks ({locks.length})
          </button>
        ) : null}

        <span className={styles.calBadge}>
          {calStatus === "loading"
            ? "Loading calibration…"
            : `Calibration: ${fmtDate(result.calibrationDate)}`}
        </span>
      </div>

      {simState.error ? (
        <div className={styles.unknownBanner}>
          <strong>Simulator:</strong> {simState.error}
        </div>
      ) : null}

      {activeSim ? (
        <div className={`${styles.simBanner} ${simIsStale ? styles.simStaleBanner : ""}`}>
          <span>
            {simIsStale ? (
              <>
                <strong>Settings or locks changed</strong> — showing last frame-exact simulation ({activeSim.matchesSimulated} matches).
              </>
            ) : (
              <>
                <strong>Frame-Exact Simulation</strong> · {activeSim.matchesSimulated} full 12-runner matches · Mood{" "}
                {activeSim.mood === 5 ? "Great (5)" : "Good (4)"} · Support +{activeSim.supportBonusPct}% · Opp +{fmtNum(activeSim.oppMargin)}
              </>
            )}
          </span>
          {simIsStale ? (
            <button
              type="button"
              className={styles.simBannerBtn}
              disabled={simState.loading}
              onClick={() => void runExactSim("optimize")}
            >
              Re-simulate
            </button>
          ) : null}
        </div>
      ) : null}

      {activeSim ? (
        <>
          <div className={styles.kpis}>
            <div className={styles.kpi}>
              <span className={styles.kpiLabel}>Mean Score</span>
              <strong className={styles.kpiVal}>{fmtNum(activeSim.meanScore)}</strong>
            </div>
            <div className={styles.kpi}>
              <span className={styles.kpiLabel}>P90 Ceiling</span>
              <strong className={styles.kpiVal}>{fmtNum(activeSim.p90Score)}</strong>
            </div>
            <div className={styles.kpi}>
              <span className={styles.kpiLabel}>Max Roll</span>
              <strong className={styles.kpiVal}>{fmtNum(activeSim.maxScore)}</strong>
            </div>
            <div className={styles.kpi}>
              <span className={styles.kpiLabel}>Total Rating (Avg)</span>
              <strong className={styles.kpiVal}>
                {fmtNum(activeSim.totalRating)} <small>({fmtNum(activeSim.avgRating)})</small>
              </strong>
            </div>
            <div className={styles.kpi}>
              <span className={styles.kpiLabel}>Opponent Bonus</span>
              <strong className={styles.kpiVal}>+{activeSim.opponentBonusPct}%</strong>
            </div>
            <div className={styles.kpi}>
              <span className={styles.kpiLabel}>Distinct Styles</span>
              <strong className={styles.kpiVal}>{activeSim.distinctStyles} / 15</strong>
            </div>
          </div>

          {activeSim.warnings.length > 0 ? (
            <div className={styles.unknownBanner}>
              <strong>Notes:</strong> {activeSim.warnings.join(" · ")}
            </div>
          ) : null}

          <div className={styles.board}>
            {TT_TRACKS.map((track) => {
              const tr = activeSim.tracks[track];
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
      ) : (
        <>
          <div className={styles.kpis}>
            <div className={styles.kpi}>
              <span className={styles.kpiLabel}>
                {mode === "skills_only" ? "Est. Base Score" : "Est. Match Score"}
              </span>
              <strong className={styles.kpiVal}>{fmtNum(result.estimatedMatchScore)}</strong>
            </div>
            <div className={styles.kpi}>
              <span className={styles.kpiLabel}>Total Rating (Avg)</span>
              <strong className={styles.kpiVal}>
                {fmtNum(result.totalRating)} <small>({fmtNum(result.avgRating)})</small>
              </strong>
            </div>
            <div className={styles.kpi}>
              <span className={styles.kpiLabel}>Opponent Bonus</span>
              <strong className={styles.kpiVal}>
                +{result.opponentBonusPct}% <small>({result.totalMultiplier}x)</small>
              </strong>
            </div>
            <div className={styles.kpi}>
              <span className={styles.kpiLabel}>Distinct Styles</span>
              <strong className={styles.kpiVal}>{result.distinctStyleCount} / 15</strong>
            </div>
            <div className={styles.kpi}>
              <span className={styles.kpiLabel}>Uncalibrated Skills</span>
              <strong
                className={`${styles.kpiVal} ${result.totalUnknownSkills > 0 ? styles.kpiWarn : ""}`}
              >
                {result.totalUnknownSkills}
              </strong>
            </div>
          </div>

          {result.warnings.length > 0 ? (
            <div className={styles.unknownBanner}>
              <strong>Notes:</strong> {result.warnings.join(" · ")}
            </div>
          ) : null}

          {result.totalUnknownSkills > 0 ? (
            <div className={styles.unknownBanner}>
              <strong>Uncalibrated skills detected ({result.totalUnknownSkills}):</strong>{" "}
              {result.unknownSkillNames.join(", ")} — distance/style mismatches are auto-zeroed; valid
              skills use fallback estimates until calibration data updates.
            </div>
          ) : null}

          <div className={styles.board}>
            {TT_TRACKS.map((track) => {
              const tr = result.tracks[track];
              return (
                <div key={track} className={styles.column}>
                  <div className={styles.colHeader}>
                    <strong>{TT_TRACK_LABELS[track]}</strong>
                    <span title={`Track rating sum: ${fmtNum(tr.trackRating)}`}>
                      {fmtNum(tr.trackBaseScore)} EV · {tr.distinctStyles}/3 styles
                    </span>
                  </div>
                  <div className={styles.colCards}>
                    {tr.runners.length === 0 ? (
                      <p className={styles.emptyCol}>No eligible A/S runners found.</p>
                    ) : (
                      tr.runners.map((r, idx) => renderHeuristicCard(track, r, idx))
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </>
      )}
    </section>
  );
}
