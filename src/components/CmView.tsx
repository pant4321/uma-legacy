import { useSmallScreen } from "../lib/useSmallScreen";
import { fingerprint, forgetRun, readRun, ResultHistory, RunSession } from "../lib/optimizerSession";
import { useEffect, useMemo, useRef, useState } from "react";
import { parseCustomOpponentJson, veteransToCustomOpponentTeam, type VeteranLike } from "../lib/cmOptimizer";
import {
  computeStyleMix,
  type CmComp,
  type CmCompEval,
  type CmLobbyFilter,
  type CmLockedSlot,
  type CmOptimizeProgress,
  type CmOptimizeResult,
  type CmPreset,
  type CmPresetIndex,
  type CmPresetTeam,
  type CmTier,
} from "../lib/cmTypes";
import {
  fetchCmPreset,
  fetchCmPresetIndex,
  runCmEvalLab,
  runCmTeamOptimizer,
  type CmProgress,
} from "../lib/cmWasmClient";
import type { Veteran } from "../types";
import { CmCustomOpponents } from "./CmCustomOpponents";
import { CmLabPanel } from "./CmLabPanel";
import { CmOptimizerPanel } from "./CmOptimizerPanel";
import {
  bestStyleForVeteran,
  defaultThreeSlots,
  fmtPct,
  parseCourseDist,
  partitionVeteransByCourse,
  type LockDraft,
  type SlotConfig,
} from "./cmUiUtils";
import styles from "./CmView.module.css";

type CmSubTab = "optimizer" | "lab";

const TIER_OPTIONS: Array<{ value: CmTier; label: string }> = [
  { value: "finals", label: "Finals" },
  { value: "graded_a", label: "Graded A" },
  { value: "graded_b", label: "Graded B" },
  { value: "open", label: "Open" },
];

const LOBBY_OPTIONS: Array<{ value: CmLobbyFilter; label: string }> = [
  { value: "all", label: "Meta Mix (All)" },
  { value: "runaway", label: "Runaway Rooms" },
  { value: "double_debuffer", label: "Double Debuffer" },
  { value: "front_heavy", label: "Front-Heavy" },
  { value: "pace_heavy", label: "Pace-Heavy" },
  { value: "backliner", label: "Backliner" },
  { value: "mixed", label: "Mixed" },
];

function isAbortError(err: unknown): boolean {
  return err instanceof DOMException && err.name === "AbortError";
}

type CmSnapshot = {
  cmId: number;
  presetKey: string;
  tier: CmTier;
  lobbyFilter: CmLobbyFilter;
  parfait: boolean;
  locks: [LockDraft, LockDraft];
  customOpponents: CmPresetTeam[];
  useCustomOpponents: boolean;
};

type Props = {
  rosterKey: string;
  veterans: Veteran[];
  apiOrigin: string;
};

export function CmView({ veterans, apiOrigin, rosterKey }: Props) {
  const [saved] = useState(() => readRun<CmSnapshot, CmOptimizeResult>("cm", rosterKey));
  const restored = useRef(false);
  const [resuming, setResuming] = useState(false);
  const [presetIndex, setPresetIndex] = useState<CmPresetIndex | null>(null);
  const [selectedCmId, setSelectedCmId] = useState<number | "current">("current");
  const [preset, setPreset] = useState<CmPreset | null>(null);
  const [presetLoading, setPresetLoading] = useState(true);
  const [presetError, setPresetError] = useState<string | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);

  const [subTab, setSubTab] = useState<CmSubTab>("optimizer");
  const [tier, setTier] = useState<CmTier>("graded_a");
  const [lobbyFilter, setLobbyFilter] = useState<CmLobbyFilter>("all");
  const [parfait, setParfait] = useState(true);
  const [races, setRaces] = useState(1000);

  const [lockOpen, setLockOpen] = useState(false);
  const [locks, setLocks] = useState<[LockDraft, LockDraft]>([
    { enabled: false, vetId: 0, style: 0 },
    { enabled: false, vetId: 0, style: 0 },
  ]);
  const [optResult, setOptResult] = useState<CmOptimizeResult | null>(null);
  const [optProgress, setOptProgress] = useState<CmOptimizeProgress | null>(null);

  const [slots, setSlots] = useState<[SlotConfig, SlotConfig, SlotConfig] | null>(() =>
    defaultThreeSlots(veterans, 1),
  );
  const [swapEnabled, setSwapEnabled] = useState(false);
  const [swapSlotIndex, setSwapSlotIndex] = useState<0 | 1 | 2>(0);
  const [swapConfig, setSwapConfig] = useState<SlotConfig | null>(null);
  const [evalResults, setEvalResults] = useState<CmCompEval[] | null>(null);
  const [labProgress, setLabProgress] = useState<CmProgress | null>(null);

  const [customOpen, setCustomOpen] = useState(false);
  const [useCustomOpponents, setUseCustomOpponents] = useState(false);
  const [customOpponents, setCustomOpponents] = useState<CmPresetTeam[]>([]);
  const [customError, setCustomError] = useState<string | null>(null);
  const [sparringSlots, setSparringSlots] = useState<[SlotConfig, SlotConfig, SlotConfig] | null>(() =>
    defaultThreeSlots(veterans, 1),
  );
  const customSeqRef = useRef(0);

  const [running, setRunning] = useState(false);
  const [runError, setRunError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const runSeqRef = useRef(0);

  useEffect(() => () => {
    abortRef.current?.abort();
  }, []);

  useEffect(() => {
    let cancelled = false;
    setPresetLoading(true);
    setPresetError(null);
    fetchCmPresetIndex(apiOrigin)
      .then((idx) => {
        if (cancelled) return;
        setPresetIndex(idx);
        const previous = idx.presets.find(p => p.cmId === saved?.config.cmId);
        const initialId = previous?.cmId ?? (idx.currentCmId > 0 ? idx.currentCmId : "current");
        setSelectedCmId(initialId);
        const entry = idx.presets.find((p) => p.cmId === initialId) ?? idx.presets[0];
        return fetchCmPreset(initialId, apiOrigin, entry?.url);
      })
      .then((loaded) => {
        if (cancelled || !loaded) return;
        setPreset(loaded);
        setPresetLoading(false);
      })
      .catch((err) => {
        if (cancelled) return;
        setPresetError(err instanceof Error ? err.message : "Failed to load CM preset.");
        setPresetLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [apiOrigin, reloadNonce]);

  const courseGround = preset?.meta.ground ?? 1;
  const courseDist = useMemo(() => parseCourseDist(preset?.meta.courseLabel), [preset?.meta.courseLabel]);

  const sortedVeterans = useMemo(
    () => [...veterans].sort((a, b) => b.rankScore - a.rankScore),
    [veterans],
  );
  const vetById = useMemo(() => new Map(veterans.map((v) => [v.id, v])), [veterans]);
  const groupedAllVeterans = useMemo(
    () => partitionVeteransByCourse(sortedVeterans, courseGround, courseDist),
    [sortedVeterans, courseGround, courseDist],
  );

  useEffect(() => {
    const next = defaultThreeSlots(veterans, courseGround, courseDist);
    setSlots(next);
    setSparringSlots(next);
    setSwapConfig(null);
    setSwapEnabled(false);
    setEvalResults(null);
    setOptResult(null);
    setRunError(null);
    if (next) {
      setLocks([
        { enabled: false, vetId: next[0].vetId, style: 0 },
        { enabled: false, vetId: next[1].vetId, style: 0 },
      ]);
    }
  }, [rosterKey, courseGround, courseDist]);

  useEffect(() => {
    if (!preset || !saved || restored.current) return;
    restored.current = true;
    const cfg = saved.config;
    if (cfg.presetKey !== fingerprint(["team-screen-v5", preset])) return;
    setTier(cfg.tier);
    setLobbyFilter(cfg.lobbyFilter);
    setParfait(cfg.parfait);
    setLocks(cfg.locks);
    setLockOpen(cfg.locks.some(l => l.enabled));
    setCustomOpponents(cfg.customOpponents);
    setUseCustomOpponents(cfg.useCustomOpponents);
    customSeqRef.current = Math.max(0, ...cfg.customOpponents.map(t => Number(t.id.split("_").pop()) || 0));
    if (saved.result) setOptResult(saved.result);
    else setResuming(true);
  }, [preset, saved]);

  useEffect(() => {
    if (!resuming) return;
    setResuming(false);
    void handleRunOptimize(true);
  }, [resuming]);

  const styleMix = useMemo(
    () => (preset ? computeStyleMix(preset, tier) : null),
    [preset, tier],
  );

  const activeCustomTeams = useCustomOpponents && customOpponents.length > 0 ? customOpponents : undefined;
  const activeLockCount = locks.filter((l) => l.enabled && l.vetId > 0).length;

  const [optHistory] = useState(() => new ResultHistory<CmOptimizeResult>(12, "cm-opt"));
  const [labHistory] = useState(() => new ResultHistory<CmCompEval>(40, "cm-lab"));
  const presetKey = useMemo(() => fingerprint(["team-screen-v5", preset]), [preset]);
  const config: CmSnapshot = {
    cmId: preset?.meta.cmId ?? 0, presetKey, tier, lobbyFilter,
    parfait, locks, customOpponents, useCustomOpponents,
  };
  const activeLocks: CmLockedSlot[] = locks
    .filter((l) => l.enabled && l.vetId > 0)
    .map((l) => ({
      vetId: l.vetId,
      ...(l.style !== 0 ? { style: l.style } : {}),
    }));
  const contextKey = useMemo(() => fingerprint({
    rosterKey, presetKey, tier, lobbyFilter, parfait: tier === "finals" || parfait,
    opponents: activeCustomTeams,
  }), [rosterKey, presetKey, tier, lobbyFilter, parfait, activeCustomTeams]);
  const optKey = JSON.stringify([contextKey, [...activeLocks].sort((a, b) => a.vetId - b.vetId)]);
  const lookupOpt = useRef(false);

  useEffect(() => {
    if (!lookupOpt.current || !preset || presetLoading || running) return;
    lookupOpt.current = false;
    const hit = optHistory.get(optKey);
    if (hit) {
      setRunError(null);
      setOptResult(hit);
      new RunSession("cm", rosterKey, config).finish(hit);
    }
  });

  const labComps = useMemo(() => {
    if (!slots) return [];
    const make = (id: string, team: SlotConfig[]): CmComp => ({
      id,
      vetIds: [team[0].vetId, team[1].vetId, team[2].vetId],
      styles: [team[0].style, team[1].style, team[2].style],
    });
    const comps = [make("base", slots)];
    if (swapEnabled && swapConfig) {
      comps.push(make("swap", slots.map((s, i) => i === swapSlotIndex ? swapConfig : s)));
    }
    return comps;
  }, [slots, swapEnabled, swapConfig, swapSlotIndex]);

  // The base/swap label is presentation only. Preserve slot order for seeded races.
  const labKeys = useMemo(() => labComps.map(c =>
    JSON.stringify([contextKey, races, c.vetIds, c.styles])), [contextKey, races, labComps]);

  useEffect(() => {
    const hits = labKeys.map(key => labHistory.get(key));
    if (hits.length && hits.every(Boolean)) {
      setEvalResults(hits.map((hit, i) => ({ ...hit!, id: labComps[i].id })));
      setRunError(null);
    }
  }, [labKeys, labComps, labHistory, subTab]);

  function clearResults() {
    lookupOpt.current = true;
    if (optProgress) handleCancelRun();
    forgetRun("cm");
    setEvalResults(null);
    setOptResult(null);
  }

  async function handleSelectCm(nextId: number) {
    setSelectedCmId(nextId);
    setPresetLoading(true);
    setPresetError(null);
    clearResults();
    try {
      const entry = presetIndex?.presets.find((p) => p.cmId === nextId);
      const loaded = await fetchCmPreset(nextId, apiOrigin, entry?.url);
      setPreset(loaded);
    } catch (err) {
      setPresetError(err instanceof Error ? err.message : "Failed to switch CM preset.");
    } finally {
      setPresetLoading(false);
    }
  }

  function handleCancelRun() {
    if (optProgress) forgetRun("cm");
    abortRef.current?.abort();
    abortRef.current = null;
    runSeqRef.current++;
    setRunning(false);
    setLabProgress(null);
    setOptProgress(null);
  }

  async function handleRunOptimize(resume = false) {
    if (!preset) return;
    if (activeLocks.length === 2) {
      const c0 = vetById.get(activeLocks[0].vetId)?.charaId;
      const c1 = vetById.get(activeLocks[1].vetId)?.charaId;
      if (c0 !== undefined && c0 === c1) {
        setRunError("Locked slots cannot select the same character twice.");
        return;
      }
    }

    abortRef.current?.abort();
    const ac = new AbortController();
    abortRef.current = ac;
    const seq = ++runSeqRef.current;

    const session = new RunSession("cm", rosterKey, config, resume);
    const prior = optHistory.get(optKey);
    if (prior) {
      setRunError(null);
      setOptResult(prior);
      session.finish(prior);
      return;
    }
    setRunning(true);
    setRunError(null);
    setOptResult(null);
    setOptProgress({
      stage: "screening",
      label: "Screening Ace & Support candidates...",
      completedUnits: 0,
      totalUnits: 1,
      candidateCount: veterans.length,
    });

    try {
      const out = await runCmTeamOptimizer(
        {
          veterans,
          preset,
          tier,
          lobbyFilter,
          parfait: tier === "finals" ? true : parfait,
          locked: activeLocks,
          customOpponents: activeCustomTeams,
        },
        (p) => {
          if (runSeqRef.current === seq) setOptProgress(p);
        },
        ac.signal,
        session,
      );
      if (runSeqRef.current !== seq) return;
      optHistory.set(optKey, out);
      session.finish(out);
      setOptResult(out);
      setRunning(false);
      setOptProgress(null);
    } catch (err) {
      if (runSeqRef.current !== seq || isAbortError(err)) return;
      session.cancel();
      setRunning(false);
      setOptProgress(null);
      setRunError(err instanceof Error ? err.message : "Failed to run CM Team Optimizer.");
    }
  }

  function handleToggleSwap(checked: boolean) {
    setSwapEnabled(checked);
    setEvalResults(null);
    if (checked && !swapConfig && slots) {
      const otherCharas = new Set(
        slots
          .filter((_, i) => i !== swapSlotIndex)
          .map((s) => vetById.get(s.vetId)?.charaId)
          .filter((id): id is number => id !== undefined),
      );
      const currentVetId = slots[swapSlotIndex].vetId;
      const alt =
        sortedVeterans.find((v) => v.id !== currentVetId && !otherCharas.has(v.charaId)) ??
        sortedVeterans.find((v) => !otherCharas.has(v.charaId));
      if (alt) {
        setSwapConfig({ vetId: alt.id, style: bestStyleForVeteran(alt) });
      }
    }
  }

  function updateSlot(idx: 0 | 1 | 2, patch: Partial<SlotConfig>) {
    if (!slots) return;
    const copy: [SlotConfig, SlotConfig, SlotConfig] = [{ ...slots[0] }, { ...slots[1] }, { ...slots[2] }];
    if (patch.vetId !== undefined && patch.style === undefined) {
      const v = vetById.get(patch.vetId);
      copy[idx] = { vetId: patch.vetId, style: v ? bestStyleForVeteran(v) : copy[idx].style };
    } else {
      copy[idx] = { ...copy[idx], ...patch };
    }
    setSlots(copy);
    setEvalResults(null);
  }

  function updateSwapSlotIndex(idx: 0 | 1 | 2) {
    setSwapSlotIndex(idx);
    setEvalResults(null);
    if (!slots) return;
    const otherCharas = new Set(
      slots
        .filter((_, i) => i !== idx)
        .map((s) => vetById.get(s.vetId)?.charaId)
        .filter((id): id is number => id !== undefined),
    );
    const currentSwapChara = swapConfig ? vetById.get(swapConfig.vetId)?.charaId : undefined;
    if (currentSwapChara === undefined || otherCharas.has(currentSwapChara)) {
      const alt = sortedVeterans.find((v) => v.id !== slots[idx].vetId && !otherCharas.has(v.charaId));
      if (alt) {
        setSwapConfig({ vetId: alt.id, style: bestStyleForVeteran(alt) });
      }
    }
  }

  function handleSendCompToLab(ev: CmCompEval) {
    // The finalist and Lab share the same validation schedule.
    setRaces(ev.races);
    labHistory.set(JSON.stringify([contextKey, ev.races, ev.vetIds, ev.styles]), ev);
    setSlots([
      { vetId: ev.vetIds[0], style: ev.styles[0] as 1 | 2 | 3 | 4 },
      { vetId: ev.vetIds[1], style: ev.styles[1] as 1 | 2 | 3 | 4 },
      { vetId: ev.vetIds[2], style: ev.styles[2] as 1 | 2 | 3 | 4 },
    ]);
    setSwapEnabled(false);
    setEvalResults(null);
    setSubTab("lab");
  }

  async function handleRunLab() {
    if (!preset || !slots) return;
    const activeCharas = new Set(slots.map((s) => vetById.get(s.vetId)?.charaId));
    if (activeCharas.size < 3 || activeCharas.has(undefined)) {
      setRunError("Pick 3 distinct characters for the base team.");
      return;
    }

    if (labComps[1]) {
      const swapCharas = new Set(labComps[1].vetIds.map(id => vetById.get(id)?.charaId));
      if (swapCharas.size < 3 || swapCharas.has(undefined)) {
        setRunError("Swap candidate shares a character with another slot.");
        return;
      }
    }

    const hits = labKeys.map(key => labHistory.get(key));
    const comps = labComps.filter((_, i) => !hits[i] && labKeys.indexOf(labKeys[i]) === i);
    if (!comps.length) {
      setEvalResults(hits.map((hit, i) => ({ ...hit!, id: labComps[i].id })));
      setRunError(null);
      return;
    }

    abortRef.current?.abort();
    const ac = new AbortController();
    abortRef.current = ac;
    const seq = ++runSeqRef.current;

    setRunning(true);
    setRunError(null);
    setLabProgress({ doneRaces: 0, totalRaces: races, label: "Starting CM simulation...", pct: 3 });

    try {
      const out = await runCmEvalLab(
        {
          veterans,
          comps,
          preset,
          tier,
          lobbyFilter,
          parfait: tier === "finals" ? true : parfait,
          races,
          customOpponents: activeCustomTeams,
        },
        (p) => {
          if (runSeqRef.current === seq) setLabProgress(p);
        },
        ac.signal,
      );
      if (runSeqRef.current !== seq) return;
      comps.forEach((comp, i) => labHistory.set(labKeys[labComps.indexOf(comp)], out[i]));
      setEvalResults(labComps.map((comp, i) => ({ ...labHistory.get(labKeys[i])!, id: comp.id })));
      setRunning(false);
      setLabProgress(null);
    } catch (err) {
      if (runSeqRef.current !== seq || isAbortError(err)) return;
      setRunning(false);
      setLabProgress(null);
      setRunError(err instanceof Error ? err.message : "Failed to run CM simulation.");
    }
  }

  function handleImportCustomJson(raw: string): boolean {
    setCustomError(null);
    try {
      const parsed = parseCustomOpponentJson(raw);
      const tagged = parsed.map((t) => ({ ...t, id: `json_${++customSeqRef.current}` }));
      setCustomOpponents((prev) => [...prev, ...tagged]);
      setUseCustomOpponents(true);
      clearResults();
      return true;
    } catch (err) {
      setCustomError(err instanceof Error ? err.message : "Invalid opponent JSON.");
      return false;
    }
  }

  function handleAddRosterSparringTeam() {
    if (!preset || !sparringSlots) return;
    setCustomError(null);
    const vetsTuple = sparringSlots.map((s) => vetById.get(s.vetId));
    if (vetsTuple.some((v) => !v)) {
      setCustomError("Pick 3 valid roster veterans.");
      return;
    }
    const charas = new Set(vetsTuple.map((v) => v!.charaId));
    if (charas.size < 3) {
      setCustomError("Sparring team must have 3 distinct characters.");
      return;
    }
    const team = veteransToCustomOpponentTeam(
      vetsTuple as unknown as [VeteranLike, VeteranLike, VeteranLike],
      [sparringSlots[0].style, sparringSlots[1].style, sparringSlots[2].style],
      courseGround,
      courseDist,
      `roster_${++customSeqRef.current}`,
    );
    setCustomOpponents((prev) => [...prev, team]);
    setUseCustomOpponents(true);
    clearResults();
  }

  const small = useSmallScreen();
  const actions = (
    <div className={styles.actionBtns}>
      {running ? (
        <button type="button" className={styles.ghostBtn} onClick={handleCancelRun}>
          Cancel
        </button>
      ) : null}
      {subTab === "optimizer" ? (
        <button
          type="button"
          className={styles.runBtn}
          disabled={!preset || sortedVeterans.length < 3 || running}
          onClick={() => void handleRunOptimize()}
        >
          {running ? <span className={styles.spinner} aria-hidden="true" /> : null}
          {running ? "Optimizing..." : "Optimize 3-Uma Team"}
        </button>
      ) : (
        <button
          type="button"
          className={styles.runBtn}
          disabled={!preset || !slots || running}
          onClick={() => void handleRunLab()}
        >
          {running ? <span className={styles.spinner} aria-hidden="true" /> : null}
          {running
            ? "Simulating..."
            : swapEnabled && swapConfig
              ? `Compare A/B (${races.toLocaleString()})`
              : `Evaluate Team (${races.toLocaleString()})`}
        </button>
      )}
    </div>
  );

  return (
    <section className={styles.wrap} aria-label="Champions Meeting Lab">
      <div className={styles.presetBar}>
        {presetLoading ? (
          <span className={styles.presetMeta}>Loading Champions Meeting preset...</span>
        ) : presetError ? (
          <div className={styles.presetErrorRow}>
            <span className={styles.errorText}>{presetError}</span>
            <button type="button" className={styles.ghostBtn} onClick={() => setReloadNonce((n) => n + 1)}>
              Retry
            </button>
          </div>
        ) : preset ? (
          <div className={styles.presetCompactRow}>
            <div className={styles.presetTitleRow}>
              {presetIndex && presetIndex.presets.length > 1 ? (
                <select
                  className={styles.selectInput}
                  aria-label="Select Champions Meeting"
                  value={typeof selectedCmId === "number" ? selectedCmId : preset.meta.cmId}
                  onChange={(e) => void handleSelectCm(Number(e.target.value))}
                  disabled={running}
                >
                  {presetIndex.presets.map((p) => (
                    <option key={p.cmId} value={p.cmId}>
                      CM{p.cmId} · {p.name}
                    </option>
                  ))}
                </select>
              ) : (
                <strong className={styles.presetName}>
                  CM{preset.meta.cmId} · {preset.meta.name}
                </strong>
              )}
              <span className={styles.presetMeta}>
                {preset.meta.courseLabel || `Course ${preset.meta.courseId}`}
                {preset.meta.conditionsLabel ? ` · ${preset.meta.conditionsLabel}` : ""} ·{" "}
                {new Date(preset.meta.snapshotAt).toLocaleDateString()}
              </span>
            </div>

            {activeCustomTeams ? (
              <span className={styles.customPill}>
                Using {activeCustomTeams.length} custom sparring team{activeCustomTeams.length === 1 ? "" : "s"}
              </span>
            ) : styleMix && styleMix.total > 0 ? (
              <details key={String(small)} open={!small} className={styles.mixLine}>
                <summary>Lobby breakdown</summary>
                {preset.teams.length} teams · Runaway {fmtPct(styleMix.runaway, styleMix.total)} · Front{" "}
                {fmtPct(styleMix.front, styleMix.total)} · Pace {fmtPct(styleMix.pace, styleMix.total)} · Late{" "}
                {fmtPct(styleMix.late, styleMix.total)} · End {fmtPct(styleMix.end, styleMix.total)} · Debuff{" "}
                {fmtPct(styleMix.debuffer, styleMix.total)}
              </details>
            ) : null}
          </div>
        ) : null}
      </div>

      <div className={styles.controls}>
        <div className={styles.seg}>
          <button
            type="button"
            disabled={running}
            className={`${styles.segBtn} ${subTab === "optimizer" ? styles.segOn : ""}`}
            onClick={() => setSubTab("optimizer")}
          >
            Team Optimizer
          </button>
          <button
            type="button"
            disabled={running}
            className={`${styles.segBtn} ${subTab === "lab" ? styles.segOn : ""}`}
            onClick={() => setSubTab("lab")}
          >
            Ace A/B Lab
          </button>
        </div>

        <div className={styles.controlGroup}>
          <span className={styles.label}>Tier</span>
          <div className={styles.seg}>
            {TIER_OPTIONS.map((t) => (
              <button
                key={t.value}
                type="button"
                className={`${styles.segBtn} ${tier === t.value ? styles.segOn : ""}`}
                onClick={() => {
                  setTier(t.value);
                  clearResults();
                }}
              >
                {t.label}
              </button>
            ))}
          </div>
        </div>

        <label className={styles.controlGroup}>
          <span className={styles.label}>Lobby</span>
          <select
            className={styles.selectInput}
            value={lobbyFilter}
            disabled={Boolean(activeCustomTeams)}
            onChange={(e) => {
              setLobbyFilter(e.target.value as CmLobbyFilter);
              clearResults();
            }}
          >
            {LOBBY_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        </label>

        <label className={styles.checkGroup}>
          <input
            type="checkbox"
            checked={tier === "finals" ? true : parfait}
            disabled={tier === "finals"}
            onChange={(e) => {
              setParfait(e.target.checked);
              clearResults();
            }}
          />
          <span>{tier === "finals" ? "Great mood (Finals)" : "Parfait (Great mood)"}</span>
        </label>

        {subTab === "lab" ? (
          <label className={styles.controlGroup}>
            <span className={styles.label}>Races</span>
            <select
              className={styles.selectInput}
              value={races}
              onChange={(e) => {
                setRaces(Number(e.target.value));
                setEvalResults(null);
              }}
            >
              <option value={200}>200</option>
              <option value={300}>300</option>
              <option value={500}>500</option>
              <option value={600}>600</option>
              <option value={1000}>1,000</option>
              <option value={2000}>2,000</option>
            </select>
          </label>
        ) : null}

        <div className={styles.toggleRow}>
          {subTab === "optimizer" ? (
            <button
              type="button"
              className={`${styles.ghostBtn} ${lockOpen || activeLockCount > 0 ? styles.ghostBtnActive : ""}`}
              onClick={() => setLockOpen((o) => !o)}
            >
              Lock Umas ({activeLockCount})
            </button>
          ) : null}
          <button
            type="button"
            className={`${styles.ghostBtn} ${customOpen || activeCustomTeams ? styles.ghostBtnActive : ""}`}
            onClick={() => setCustomOpen((o) => !o)}
          >
            Custom Opponents{activeCustomTeams ? ` (${activeCustomTeams.length})` : ""}
          </button>
        </div>

        {!small && actions}
      </div>

      {customOpen ? (
        <CmCustomOpponents
          useCustomOpponents={useCustomOpponents}
          onToggleUseCustom={(checked) => {
            setUseCustomOpponents(checked);
            clearResults();
          }}
          customOpponents={customOpponents}
          sparringSlots={sparringSlots}
          onChangeSparringSlots={setSparringSlots}
          vetById={vetById}
          groupedAllVeterans={groupedAllVeterans}
          customError={customError}
          onAddRosterTeam={handleAddRosterSparringTeam}
          onImportJson={handleImportCustomJson}
          onRemoveTeam={(idx) => {
            setCustomOpponents((prev) => {
              const next = prev.filter((_, i) => i !== idx);
              if (next.length === 0) setUseCustomOpponents(false);
              return next;
            });
            clearResults();
          }}
          onClearAll={() => {
            setCustomOpponents([]);
            setUseCustomOpponents(false);
            setCustomError(null);
            clearResults();
          }}
        />
      ) : null}

      {subTab === "optimizer" ? (
        <CmOptimizerPanel
          actions={small && actions}
          lockOpen={lockOpen}
          locks={locks}
          onChangeLocks={(next) => { setLocks(next); clearResults(); }}
          sortedVeterans={sortedVeterans}
          vetById={vetById}
          courseGround={courseGround}
          courseDist={courseDist}
          running={running}
          optProgress={optProgress}
          runError={runError}
          optResult={optResult}
          onSendCompToLab={handleSendCompToLab}
        />
      ) : (
        <CmLabPanel
          actions={small && actions}
          slots={slots}
          onUpdateSlot={updateSlot}
          swapEnabled={swapEnabled}
          onToggleSwap={handleToggleSwap}
          swapSlotIndex={swapSlotIndex}
          onUpdateSwapSlotIndex={updateSwapSlotIndex}
          swapConfig={swapConfig}
          onChangeSwapConfig={(next) => {
            setSwapConfig(next);
            setEvalResults(null);
          }}
          sortedVeterans={sortedVeterans}
          vetById={vetById}
          courseGround={courseGround}
          courseDist={courseDist}
          running={running}
          labProgress={labProgress}
          runError={runError}
          evalResults={evalResults}
        />
      )}
    </section>
  );
}
