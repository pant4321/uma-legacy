import { useEffect, useMemo, useRef, useState } from "react";
import { parseCustomOpponentJson, veteransToCustomOpponentTeam, type VeteranLike } from "../lib/cmOptimizer";
import {
  computeStyleMix,
  wilsonCI95,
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
  type ScreenedCandidate,
} from "../lib/cmTypes";
import {
  fetchCmPreset,
  fetchCmPresetIndex,
  runCmEvalLab,
  runCmTeamOptimizer,
  type CmProgress,
} from "../lib/cmWasmClient";
import { APTITUDE_LETTERS, type Aptitudes, type Veteran } from "../types";
import { UmaIcon } from "./UmaIcon";
import styles from "./CmView.module.css";

type StyleNum = 1 | 2 | 3 | 4;
type CmSubTab = "optimizer" | "lab";
type SlotConfig = { vetId: number; style: StyleNum };
type LockDraft = { enabled: boolean; vetId: number; style: 0 | StyleNum }; // 0 = auto style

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

const ARCHETYPE_LABELS: Record<string, string> = {
  runaway: "Runaway",
  double_debuffer: "Double Debuffer",
  front_heavy: "Front-Heavy",
  pace_heavy: "Pace-Heavy",
  backliner: "Backliner",
  mixed: "Mixed",
};

const STYLE_LABELS: Record<StyleNum, string> = {
  1: "Front",
  2: "Pace",
  3: "Late",
  4: "End",
};

const ROLE_LABELS: Record<ScreenedCandidate["role"], string> = {
  ace: "Ace",
  debuffer: "Debuffer",
  runaway: "Runaway",
  front_helper: "Front Helper",
};

const STYLE_APT_KEYS: Record<StyleNum, keyof Aptitudes> = {
  1: "nige",
  2: "senko",
  3: "sashi",
  4: "oikomi",
};

function bestStyleForVeteran(v: Veteran): StyleNum {
  const candidates: Array<{ style: StyleNum; apt: number }> = [
    { style: 1, apt: v.aptitudes.nige },
    { style: 2, apt: v.aptitudes.senko },
    { style: 3, apt: v.aptitudes.sashi },
    { style: 4, apt: v.aptitudes.oikomi },
  ];
  candidates.sort((a, b) => b.apt - a.apt);
  return candidates[0].style;
}

function defaultThreeSlots(veterans: Veteran[], ground: number): [SlotConfig, SlotConfig, SlotConfig] | null {
  const sorted = [...veterans].sort((a, b) => {
    const aSurf = ground === 2 ? a.aptitudes.dirt : a.aptitudes.turf;
    const bSurf = ground === 2 ? b.aptitudes.dirt : b.aptitudes.turf;
    const aEligible = aSurf >= 6 ? 1 : 0;
    const bEligible = bSurf >= 6 ? 1 : 0;
    if (aEligible !== bEligible) return bEligible - aEligible;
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

function parseCourseDist(courseLabel?: string): number {
  if (!courseLabel) return 2000;
  const match = courseLabel.replace(/,/g, "").match(/(\d{4})\s*m/i);
  return match ? Number(match[1]) : 2000;
}

function fmtPct(num: number, den: number): string {
  if (den <= 0) return "0.0%";
  return `${((num / den) * 100).toFixed(1)}%`;
}

function fmtDeltaPct(delta: number): string {
  const pct = delta * 100;
  const sign = pct > 0 ? "+" : "";
  return `${sign}${pct.toFixed(1)}%`;
}

function isAbortError(err: unknown): boolean {
  return err instanceof DOMException && err.name === "AbortError";
}

type Props = {
  veterans: Veteran[];
  apiOrigin: string;
};

export function CmView({ veterans, apiOrigin }: Props) {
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

  // Team Optimizer state
  const [locks, setLocks] = useState<[LockDraft, LockDraft]>([
    { enabled: false, vetId: 0, style: 0 },
    { enabled: false, vetId: 0, style: 0 },
  ]);
  const [optResult, setOptResult] = useState<CmOptimizeResult | null>(null);
  const [optProgress, setOptProgress] = useState<CmOptimizeProgress | null>(null);

  // Ace A/B Lab state
  const [slots, setSlots] = useState<[SlotConfig, SlotConfig, SlotConfig] | null>(() =>
    defaultThreeSlots(veterans, 1),
  );
  const [swapEnabled, setSwapEnabled] = useState(false);
  const [swapSlotIndex, setSwapSlotIndex] = useState<0 | 1 | 2>(0);
  const [swapConfig, setSwapConfig] = useState<SlotConfig | null>(null);
  const [evalResults, setEvalResults] = useState<CmCompEval[] | null>(null);
  const [labProgress, setLabProgress] = useState<CmProgress | null>(null);

  // Custom Opponents (Phase 4)
  const [customOpen, setCustomOpen] = useState(false);
  const [useCustomOpponents, setUseCustomOpponents] = useState(false);
  const [customOpponents, setCustomOpponents] = useState<CmPresetTeam[]>([]);
  const [customJsonInput, setCustomJsonInput] = useState("");
  const [customError, setCustomError] = useState<string | null>(null);
  const [sparringSlots, setSparringSlots] = useState<[SlotConfig, SlotConfig, SlotConfig] | null>(() =>
    defaultThreeSlots(veterans, 1),
  );

  const [running, setRunning] = useState(false);
  const [runError, setRunError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const runSeqRef = useRef(0);

  // Load CM preset index once per apiOrigin / retry
  useEffect(() => {
    let cancelled = false;
    setPresetLoading(true);
    setPresetError(null);
    fetchCmPresetIndex(apiOrigin)
      .then((idx) => {
        if (cancelled) return;
        setPresetIndex(idx);
        const initialId = idx.currentCmId > 0 ? idx.currentCmId : "current";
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

  async function handleSelectCm(nextId: number) {
    setSelectedCmId(nextId);
    setPresetLoading(true);
    setPresetError(null);
    setOptResult(null);
    setEvalResults(null);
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

  const sortedVeterans = useMemo(
    () => [...veterans].sort((a, b) => b.rankScore - a.rankScore),
    [veterans],
  );
  const vetById = useMemo(() => new Map(veterans.map((v) => [v.id, v])), [veterans]);

  useEffect(() => {
    const next = defaultThreeSlots(veterans, preset?.meta.ground ?? 1);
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
  }, [veterans, preset?.meta.ground]);

  const styleMix = useMemo(
    () => (preset ? computeStyleMix(preset, tier) : null),
    [preset, tier],
  );

  const activeCustomTeams = useCustomOpponents && customOpponents.length > 0 ? customOpponents : undefined;

  function clearResults() {
    setEvalResults(null);
    setOptResult(null);
  }

  function handleCancelRun() {
    abortRef.current?.abort();
    abortRef.current = null;
    runSeqRef.current++;
    setRunning(false);
    setLabProgress(null);
    setOptProgress(null);
  }

  // Team Optimizer runner
  async function handleRunOptimize() {
    if (!preset) return;
    const activeLocks: CmLockedSlot[] = locks
      .filter((l) => l.enabled && l.vetId > 0)
      .map((l) => ({
        vetId: l.vetId,
        ...(l.style !== 0 ? { style: l.style } : {}),
      }));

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
      );
      if (runSeqRef.current !== seq) return;
      setOptResult(out);
      setRunning(false);
      setOptProgress(null);
    } catch (err) {
      if (runSeqRef.current !== seq || isAbortError(err)) return;
      setRunning(false);
      setOptProgress(null);
      setRunError(err instanceof Error ? err.message : "Failed to run CM Team Optimizer.");
    }
  }

  // Ace A/B Lab helpers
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
      if (alt) setSwapConfig({ vetId: alt.id, style: bestStyleForVeteran(alt) });
    }
  }

  function handleSendCompToLab(ev: CmCompEval) {
    setSlots([
      { vetId: ev.vetIds[0], style: ev.styles[0] as StyleNum },
      { vetId: ev.vetIds[1], style: ev.styles[1] as StyleNum },
      { vetId: ev.vetIds[2], style: ev.styles[2] as StyleNum },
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

    const baseComp: CmComp = {
      id: "base",
      vetIds: [slots[0].vetId, slots[1].vetId, slots[2].vetId],
      styles: [slots[0].style, slots[1].style, slots[2].style],
    };
    const comps: CmComp[] = [baseComp];

    if (swapEnabled && swapConfig) {
      const swapSlots: [SlotConfig, SlotConfig, SlotConfig] = [{ ...slots[0] }, { ...slots[1] }, { ...slots[2] }];
      swapSlots[swapSlotIndex] = { ...swapConfig };
      const swapCharas = new Set(swapSlots.map((s) => vetById.get(s.vetId)?.charaId));
      if (swapCharas.size < 3 || swapCharas.has(undefined)) {
        setRunError("Swap candidate shares a character with another slot.");
        return;
      }
      comps.push({
        id: "swap",
        vetIds: [swapSlots[0].vetId, swapSlots[1].vetId, swapSlots[2].vetId],
        styles: [swapSlots[0].style, swapSlots[1].style, swapSlots[2].style],
      });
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
      setEvalResults(out);
      setRunning(false);
      setLabProgress(null);
    } catch (err) {
      if (runSeqRef.current !== seq || isAbortError(err)) return;
      setRunning(false);
      setLabProgress(null);
      setRunError(err instanceof Error ? err.message : "Failed to run CM simulation.");
    }
  }

  // Custom Opponents handlers
  function handleParseCustomJson() {
    setCustomError(null);
    try {
      const parsed = parseCustomOpponentJson(customJsonInput);
      const next = [...customOpponents, ...parsed.map((t, i) => ({ ...t, id: `json_${customOpponents.length + i + 1}` }))];
      setCustomOpponents(next);
      setUseCustomOpponents(true);
      setCustomJsonInput("");
      clearResults();
    } catch (err) {
      setCustomError(err instanceof Error ? err.message : "Invalid opponent JSON.");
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
      preset.meta.ground,
      parseCourseDist(preset.meta.courseLabel),
      `roster_${customOpponents.length + 1}`,
    );
    setCustomOpponents((prev) => [...prev, team]);
    setUseCustomOpponents(true);
    clearResults();
  }

  function renderSlotPicker(idx: 0 | 1 | 2) {
    if (!slots) return null;
    const current = slots[idx];
    const currentVet = vetById.get(current.vetId);
    const blockedCharas = new Set(
      slots
        .filter((_, i) => i !== idx)
        .map((s) => vetById.get(s.vetId)?.charaId)
        .filter((id): id is number => id !== undefined),
    );
    const options = sortedVeterans.filter((v) => v.id === current.vetId || !blockedCharas.has(v.charaId));
    const surfLetter = currentVet
      ? APTITUDE_LETTERS[(preset?.meta.ground ?? 1) === 2 ? currentVet.aptitudes.dirt : currentVet.aptitudes.turf] ?? "?"
      : "?";
    const styleLetter = currentVet ? APTITUDE_LETTERS[currentVet.aptitudes[STYLE_APT_KEYS[current.style]]] ?? "?" : "?";

    return (
      <div className={styles.slotCard} key={idx}>
        <div className={styles.slotHeader}>
          <span className={styles.slotBadge}>Slot {idx + 1}</span>
          {currentVet ? (
            <span className={styles.slotMeta}>
              Surface {surfLetter} · Style {styleLetter} · Rank {currentVet.rankScore.toLocaleString()}
            </span>
          ) : null}
        </div>
        <div className={styles.slotBody}>
          {currentVet ? <UmaIcon cardId={currentVet.cardId} name={currentVet.name} size="md" /> : null}
          <div className={styles.slotControls}>
            <select
              className={styles.selectInput}
              value={current.vetId}
              onChange={(e) => updateSlot(idx, { vetId: Number(e.target.value) })}
              aria-label={`Slot ${idx + 1} veteran`}
            >
              {options.map((v) => (
                <option key={v.id} value={v.id}>
                  [{v.rankScore.toLocaleString()}] {v.name} ({v.title})
                </option>
              ))}
            </select>
            <div className={styles.styleRow}>
              <span className={styles.smallLabel}>Style</span>
              <div className={styles.seg}>
                {([1, 2, 3, 4] as StyleNum[]).map((st) => (
                  <button
                    key={st}
                    type="button"
                    className={`${styles.segBtn} ${current.style === st ? styles.segOn : ""}`}
                    onClick={() => updateSlot(idx, { style: st })}
                  >
                    {STYLE_LABELS[st]}
                  </button>
                ))}
              </div>
            </div>
          </div>
        </div>
      </div>
    );
  }

  function renderSwapPicker() {
    if (!slots) return null;
    const blockedCharas = new Set(
      slots
        .filter((_, i) => i !== swapSlotIndex)
        .map((s) => vetById.get(s.vetId)?.charaId)
        .filter((id): id is number => id !== undefined),
    );
    const options = sortedVeterans.filter((v) => !blockedCharas.has(v.charaId));
    const currentSwapVet = swapConfig ? vetById.get(swapConfig.vetId) : null;

    return (
      <div className={styles.swapBox}>
        <div className={styles.swapHeader}>
          <label className={styles.checkGroup}>
            <input
              type="checkbox"
              checked={swapEnabled}
              onChange={(e) => handleToggleSwap(e.target.checked)}
            />
            <span>Compare 1-slot swap (Ace A/B Lab)</span>
          </label>
          {swapEnabled ? (
            <div className={styles.controlGroup}>
              <span className={styles.smallLabel}>Replace</span>
              <div className={styles.seg}>
                {([0, 1, 2] as const).map((idx) => (
                  <button
                    key={idx}
                    type="button"
                    className={`${styles.segBtn} ${swapSlotIndex === idx ? styles.segOn : ""}`}
                    onClick={() => updateSwapSlotIndex(idx)}
                  >
                    Slot {idx + 1}
                  </button>
                ))}
              </div>
            </div>
          ) : null}
        </div>

        {swapEnabled && swapConfig ? (
          <div className={styles.swapBody}>
            {currentSwapVet ? <UmaIcon cardId={currentSwapVet.cardId} name={currentSwapVet.name} size="sm" /> : null}
            <select
              className={styles.selectInput}
              value={swapConfig.vetId}
              onChange={(e) => {
                const nextId = Number(e.target.value);
                const v = vetById.get(nextId);
                setSwapConfig({ vetId: nextId, style: v ? bestStyleForVeteran(v) : swapConfig.style });
                setEvalResults(null);
              }}
              aria-label="Swap candidate veteran"
            >
              {options.map((v) => (
                <option key={v.id} value={v.id}>
                  [{v.rankScore.toLocaleString()}] {v.name} ({v.title})
                </option>
              ))}
            </select>
            <div className={styles.seg}>
              {([1, 2, 3, 4] as StyleNum[]).map((st) => (
                <button
                  key={st}
                  type="button"
                  className={`${styles.segBtn} ${swapConfig.style === st ? styles.segOn : ""}`}
                  onClick={() => {
                    setSwapConfig({ ...swapConfig, style: st });
                    setEvalResults(null);
                  }}
                >
                  {STYLE_LABELS[st]}
                </button>
              ))}
            </div>
            {currentSwapVet ? (
              <span className={styles.slotMeta}>
                Spd {currentSwapVet.speed} · Sta {currentSwapVet.stamina} · Pow {currentSwapVet.power} · Wit {currentSwapVet.wit}
              </span>
            ) : null}
          </div>
        ) : null}
      </div>
    );
  }

  const baseEval = evalResults?.[0] ?? null;
  const swapEval = evalResults?.[1] ?? null;
  const baseWinRate = baseEval ? baseEval.teamWins / Math.max(1, baseEval.races) : 0;
  const swapWinRate = swapEval ? swapEval.teamWins / Math.max(1, swapEval.races) : 0;
  const baseCI = baseEval ? wilsonCI95(baseEval.teamWins, baseEval.races) : null;
  const swapCI = swapEval ? wilsonCI95(swapEval.teamWins, swapEval.races) : null;

  const optPct = optProgress
    ? optProgress.stage === "screening"
      ? 10
      : optProgress.stage === "round1"
        ? 15 + Math.round((optProgress.completedUnits / Math.max(1, optProgress.totalUnits)) * 30)
        : optProgress.stage === "round2"
          ? 45 + Math.round((optProgress.completedUnits / Math.max(1, optProgress.totalUnits)) * 25)
          : optProgress.stage === "round3"
            ? 70 + Math.round((optProgress.completedUnits / Math.max(1, optProgress.totalUnits)) * 28)
            : 100
    : 0;

  return (
    <section className={styles.wrap} aria-label="Champions Meeting Lab">
      <div className={styles.presetBar}>
        {presetLoading ? (
          <span className={styles.presetMeta}>Loading active Champions Meeting preset...</span>
        ) : presetError ? (
          <div className={styles.presetErrorRow}>
            <span className={styles.errorText}>{presetError}</span>
            <button type="button" className={styles.ghostBtn} onClick={() => setReloadNonce((n) => n + 1)}>
              Retry
            </button>
          </div>
        ) : preset ? (
          <>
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
                {preset.meta.conditionsLabel ? ` · ${preset.meta.conditionsLabel}` : ""}
              </span>
            </div>
            <div className={styles.presetStats}>
              <span>{preset.teams.length} sampled opponent teams</span>
              <span>Updated {new Date(preset.meta.snapshotAt).toLocaleDateString()}</span>
              {styleMix && styleMix.total > 0 ? (
                <span className={styles.mixLine}>
                  Lobby mix: Runaway {fmtPct(styleMix.runaway, styleMix.total)} · Front{" "}
                  {fmtPct(styleMix.front, styleMix.total)} · Pace {fmtPct(styleMix.pace, styleMix.total)} · Late{" "}
                  {fmtPct(styleMix.late, styleMix.total)} · End {fmtPct(styleMix.end, styleMix.total)} · Debuff{" "}
                  {fmtPct(styleMix.debuffer, styleMix.total)}
                </span>
              ) : null}
            </div>
          </>
        ) : null}
      </div>

      <div className={styles.subTabRow}>
        <div className={styles.seg}>
          <button
            type="button"
            className={`${styles.segBtn} ${subTab === "optimizer" ? styles.segOn : ""}`}
            onClick={() => setSubTab("optimizer")}
          >
            Team Optimizer
          </button>
          <button
            type="button"
            className={`${styles.segBtn} ${subTab === "lab" ? styles.segOn : ""}`}
            onClick={() => setSubTab("lab")}
          >
            Ace A/B Lab
          </button>
        </div>
        <button
          type="button"
          className={styles.ghostBtn}
          onClick={() => setCustomOpen((o) => !o)}
        >
          {activeCustomTeams
            ? `Custom Opponents (${activeCustomTeams.length} active)`
            : customOpen
              ? "Hide Custom Opponents"
              : "Custom Opponents"}
        </button>
      </div>

      {customOpen ? (
        <div className={styles.sectionBox}>
          <div className={styles.sectionHeader}>
            <span className={styles.sectionTitle}>Custom Opponents / Sparring Room</span>
            <label className={styles.checkGroup}>
              <input
                type="checkbox"
                checked={useCustomOpponents}
                disabled={customOpponents.length === 0}
                onChange={(e) => {
                  setUseCustomOpponents(e.target.checked);
                  clearResults();
                }}
              />
              <span>Override preset lobby with custom teams</span>
            </label>
          </div>

          {sparringSlots ? (
            <div className={styles.swapBody}>
              <span className={styles.smallLabel}>Build from roster:</span>
              {([0, 1, 2] as const).map((idx) => (
                <span key={idx} className={styles.controlGroup}>
                  <select
                    className={styles.selectInput}
                    aria-label={`Sparring slot ${idx + 1}`}
                    value={sparringSlots[idx].vetId}
                    onChange={(e) => {
                      const nextId = Number(e.target.value);
                      const v = vetById.get(nextId);
                      const copy: [SlotConfig, SlotConfig, SlotConfig] = [
                        { ...sparringSlots[0] },
                        { ...sparringSlots[1] },
                        { ...sparringSlots[2] },
                      ];
                      copy[idx] = { vetId: nextId, style: v ? bestStyleForVeteran(v) : copy[idx].style };
                      setSparringSlots(copy);
                    }}
                  >
                    {sortedVeterans.map((v) => (
                      <option key={v.id} value={v.id}>
                        [{v.rankScore}] {v.name} ({STYLE_LABELS[bestStyleForVeteran(v)]})
                      </option>
                    ))}
                  </select>
                  <select
                    className={styles.selectInput}
                    aria-label={`Sparring slot ${idx + 1} style`}
                    value={sparringSlots[idx].style}
                    onChange={(e) => {
                      const copy: [SlotConfig, SlotConfig, SlotConfig] = [
                        { ...sparringSlots[0] },
                        { ...sparringSlots[1] },
                        { ...sparringSlots[2] },
                      ];
                      copy[idx].style = Number(e.target.value) as StyleNum;
                      setSparringSlots(copy);
                    }}
                  >
                    {([1, 2, 3, 4] as StyleNum[]).map((st) => (
                      <option key={st} value={st}>
                        {STYLE_LABELS[st]}
                      </option>
                    ))}
                  </select>
                </span>
              ))}
              <button type="button" className={styles.ghostBtn} onClick={handleAddRosterSparringTeam}>
                Add Roster Team
              </button>
            </div>
          ) : null}

          <textarea
            className={styles.customArea}
            value={customJsonInput}
            onChange={(e) => setCustomJsonInput(e.target.value)}
            placeholder='Paste Hakuraku team JSON, CmPresetTeam, or array of teams...'
            aria-label="Custom opponent JSON"
          />
          <div className={styles.swapHeader}>
            <div className={styles.actionBtns} style={{ marginLeft: 0 }}>
              <button
                type="button"
                className={styles.ghostBtn}
                disabled={!customJsonInput.trim()}
                onClick={handleParseCustomJson}
              >
                Import JSON Team(s)
              </button>
              {customOpponents.length > 0 ? (
                <button
                  type="button"
                  className={styles.ghostBtn}
                  onClick={() => {
                    setCustomOpponents([]);
                    setUseCustomOpponents(false);
                    setCustomError(null);
                    clearResults();
                  }}
                >
                  Clear All
                </button>
              ) : null}
            </div>
            {customError ? <span className={styles.errorText}>{customError}</span> : null}
          </div>

          {customOpponents.length > 0 ? (
            <div className={styles.customTeamList}>
              {customOpponents.map((t, idx) => (
                <span key={t.id} className={styles.customTeamTag}>
                  <strong>{t.id}</strong> (avg score{" "}
                  {Math.round((t.members[0].score + t.members[1].score + t.members[2].score) / 3).toLocaleString()})
                  <button
                    type="button"
                    className={styles.ghostBtn}
                    onClick={() => {
                      const next = customOpponents.filter((_, i) => i !== idx);
                      setCustomOpponents(next);
                      if (next.length === 0) setUseCustomOpponents(false);
                      clearResults();
                    }}
                    aria-label={`Remove ${t.id}`}
                  >
                    x
                  </button>
                </span>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}

      <div className={styles.controls}>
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
              <option value={500}>500</option>
              <option value={1000}>1,000</option>
              <option value={2000}>2,000</option>
            </select>
          </label>
        ) : null}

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
                  ? `Compare A/B (${races.toLocaleString()} races)`
                  : `Evaluate Team (${races.toLocaleString()} races)`}
            </button>
          )}
        </div>
      </div>

      {subTab === "optimizer" ? (
        <>
          {sortedVeterans.length < 3 ? (
            <div className={styles.warnBanner}>
              Load at least 3 distinct characters in your roster to run the CM Team Optimizer.
            </div>
          ) : (
            <div className={styles.sectionBox}>
              <div className={styles.sectionHeader}>
                <span className={styles.sectionTitle}>Optional Locked Slots (0-2)</span>
                <span className={styles.sectionHint}>
                  Screen splits Aces from Debuffers &amp; Runaway rabbits, then narrows Top 80 -&gt; 20 -&gt; 5 comps (1,000 CRN races).
                </span>
              </div>
              <div className={styles.lockRow}>
                {([0, 1] as const).map((idx) => {
                  const lock = locks[idx];
                  const blockedChara = locks[1 - idx].enabled
                    ? vetById.get(locks[1 - idx].vetId)?.charaId
                    : undefined;
                  const options = sortedVeterans.filter(
                    (v) => v.id === lock.vetId || v.charaId !== blockedChara,
                  );
                  return (
                    <div key={idx} className={styles.lockItem}>
                      <label className={styles.checkGroup}>
                        <input
                          type="checkbox"
                          checked={lock.enabled}
                          onChange={(e) => {
                            const copy: [LockDraft, LockDraft] = [{ ...locks[0] }, { ...locks[1] }];
                            copy[idx].enabled = e.target.checked;
                            setLocks(copy);
                          }}
                        />
                        <span>Lock Slot {idx + 1}</span>
                      </label>
                      {lock.enabled ? (
                        <>
                          <select
                            className={styles.selectInput}
                            aria-label={`Lock slot ${idx + 1} veteran`}
                            value={lock.vetId}
                            onChange={(e) => {
                              const copy: [LockDraft, LockDraft] = [{ ...locks[0] }, { ...locks[1] }];
                              copy[idx].vetId = Number(e.target.value);
                              setLocks(copy);
                            }}
                          >
                            {options.map((v) => (
                              <option key={v.id} value={v.id}>
                                [{v.rankScore.toLocaleString()}] {v.name} ({v.title})
                              </option>
                            ))}
                          </select>
                          <select
                            className={styles.selectInput}
                            aria-label={`Lock slot ${idx + 1} style`}
                            value={lock.style}
                            onChange={(e) => {
                              const copy: [LockDraft, LockDraft] = [{ ...locks[0] }, { ...locks[1] }];
                              copy[idx].style = Number(e.target.value) as 0 | StyleNum;
                              setLocks(copy);
                            }}
                          >
                            <option value={0}>Auto style</option>
                            {([1, 2, 3, 4] as StyleNum[]).map((st) => (
                              <option key={st} value={st}>
                                {STYLE_LABELS[st]}
                              </option>
                            ))}
                          </select>
                        </>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {running && optProgress ? (
            <div className={styles.progressBox}>
              <div className={styles.progressRow}>
                <span>
                  {optProgress.label}
                  {optProgress.bestWinRate !== undefined
                    ? ` · current best ${(optProgress.bestWinRate * 100).toFixed(1)}%`
                    : ""}
                </span>
                <strong>{optPct}%</strong>
              </div>
              <div className={styles.progressTrack}>
                <div className={styles.progressFill} style={{ width: `${optPct}%` }} />
              </div>
            </div>
          ) : null}

          {runError ? <div className={styles.errorBanner}>{runError}</div> : null}

          {optResult ? (
            <div className={styles.results}>
              {optResult.screen.lowSampleWarning ? (
                <div className={styles.warnBanner}>
                  Filtered lobby pool has only {optResult.screen.filteredPoolSize} opponent teams (&lt; 15); results may overfit a narrow room sample.
                </div>
              ) : null}

              <div className={styles.poolSummary}>
                <span>
                  Screened {optResult.screen.screenedPairs} builds from {optResult.screen.totalVeterans} veterans into{" "}
                  <strong>{optResult.screen.aces.length} Aces</strong> +{" "}
                  <strong>{optResult.screen.supports.length} Supports</strong> · tested{" "}
                  {optResult.totalCompsTested} comps in {(optResult.elapsedMs / 1000).toFixed(1)}s
                </span>
                {optResult.screen.supports.map((s) => {
                  const v = vetById.get(s.vetId);
                  if (!v) return null;
                  return (
                    <span key={`${s.vetId}:${s.style}`} className={styles.poolChip}>
                      {v.name} · {STYLE_LABELS[s.style]} · {ROLE_LABELS[s.role]}
                      {s.goldDebuffs + s.whiteDebuffs > 0 ? ` (${s.goldDebuffs}G/${s.whiteDebuffs}W)` : ""}
                    </span>
                  );
                })}
              </div>

              <div className={styles.compList}>
                {optResult.topComps.map((comp, rankIdx) => {
                  const ci = wilsonCI95(comp.teamWins, comp.races);
                  return (
                    <div key={comp.id} className={styles.compCard}>
                      <div className={styles.compCardTop}>
                        <div className={styles.compRank}>
                          <span className={styles.compBadge}>#{rankIdx + 1}</span>
                          <strong className={styles.kpiValue}>{fmtPct(comp.teamWins, comp.races)}</strong>
                          <span className={styles.kpiSub}>
                            {comp.teamWins}/{comp.races} wins · 95% CI {(ci[0] * 100).toFixed(1)}%–
                            {(ci[1] * 100).toFixed(1)}%
                          </span>
                        </div>
                        <button
                          type="button"
                          className={styles.ghostBtn}
                          onClick={() => handleSendCompToLab(comp)}
                        >
                          Open in A/B Lab
                        </button>
                      </div>

                      <div className={styles.compMembers}>
                        {comp.vetIds.map((vid, uIdx) => {
                          const v = vetById.get(vid);
                          const st = comp.styles[uIdx] as StyleNum;
                          return (
                            <div key={vid} className={styles.compMemberChip}>
                              {v ? <UmaIcon cardId={v.cardId} name={v.name} size="sm" /> : null}
                              <div className={styles.compMemberMeta}>
                                <span className={styles.compMemberName}>{v ? v.name : `Veteran #${vid}`}</span>
                                <span className={styles.compMemberStats}>
                                  <span className={styles.rolePill}>{STYLE_LABELS[st]}</span>{" "}
                                  Win {fmtPct(comp.memberWins[uIdx], comp.races)} · Top3{" "}
                                  {fmtPct(comp.memberTop3[uIdx], comp.races)} · HP{" "}
                                  {fmtPct(comp.memberHpSurvived[uIdx], comp.races)}
                                </span>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          ) : null}
        </>
      ) : (
        <>
          {!slots ? (
            <div className={styles.warnBanner}>
              Load at least 3 distinct characters in your roster to run Champions Meeting simulations.
            </div>
          ) : (
            <>
              <div className={styles.slotGrid}>
                {renderSlotPicker(0)}
                {renderSlotPicker(1)}
                {renderSlotPicker(2)}
              </div>
              {renderSwapPicker()}
            </>
          )}

          {running && labProgress ? (
            <div className={styles.progressBox}>
              <div className={styles.progressRow}>
                <span>{labProgress.label}</span>
                <strong>{labProgress.pct}%</strong>
              </div>
              <div className={styles.progressTrack}>
                <div className={styles.progressFill} style={{ width: `${labProgress.pct}%` }} />
              </div>
            </div>
          ) : null}

          {runError ? <div className={styles.errorBanner}>{runError}</div> : null}

          {baseEval ? (
            <div className={styles.results}>
              {baseEval.lowSampleWarning ? (
                <div className={styles.warnBanner}>
                  Filtered lobby pool has only {baseEval.filteredPoolSize} opponent teams (&lt; 15); results may overfit a narrow room sample.
                </div>
              ) : null}

              <div className={styles.kpiGrid}>
                <div className={styles.kpiCard}>
                  <span className={styles.kpiLabel}>Base Team (A) Win %</span>
                  <strong className={styles.kpiValue}>{fmtPct(baseEval.teamWins, baseEval.races)}</strong>
                  {baseCI ? (
                    <span className={styles.kpiSub}>
                      {baseEval.teamWins}/{baseEval.races} wins · 95% CI {(baseCI[0] * 100).toFixed(1)}%–
                      {(baseCI[1] * 100).toFixed(1)}%
                    </span>
                  ) : null}
                </div>

                {swapEval ? (
                  <>
                    <div className={styles.kpiCard}>
                      <span className={styles.kpiLabel}>Swap Team (B) Win %</span>
                      <strong className={styles.kpiValue}>{fmtPct(swapEval.teamWins, swapEval.races)}</strong>
                      {swapCI ? (
                        <span className={styles.kpiSub}>
                          {swapEval.teamWins}/{swapEval.races} wins · 95% CI {(swapCI[0] * 100).toFixed(1)}%–
                          {(swapCI[1] * 100).toFixed(1)}%
                        </span>
                      ) : null}
                    </div>
                    <div className={styles.kpiCard}>
                      <span className={styles.kpiLabel}>Win Rate Delta (B - A)</span>
                      <strong
                        className={`${styles.kpiValue} ${
                          swapWinRate - baseWinRate > 0.0005
                            ? styles.deltaPos
                            : swapWinRate - baseWinRate < -0.0005
                              ? styles.deltaNeg
                              : ""
                        }`}
                      >
                        {fmtDeltaPct(swapWinRate - baseWinRate)}
                      </strong>
                      <span className={styles.kpiSub}>Identical opponent lobbies &amp; RNG seeds</span>
                    </div>
                  </>
                ) : null}
              </div>

              <div className={styles.memberGrid}>
                {baseEval.vetIds.map((vid, uIdx) => {
                  const vet = vetById.get(vid);
                  const styleNum = baseEval.styles[uIdx] as StyleNum;
                  const isSwappedSlot = swapEval !== null && uIdx === swapSlotIndex;
                  const swapVet = isSwappedSlot ? vetById.get(swapEval.vetIds[uIdx]) : undefined;
                  const swapStyle = isSwappedSlot ? (swapEval.styles[uIdx] as StyleNum) : undefined;
                  return (
                    <div
                      key={`${vid}-${uIdx}`}
                      className={`${styles.memberCard} ${isSwappedSlot ? styles.memberCardSwap : ""}`}
                    >
                      <div className={styles.memberHead}>
                        <span className={styles.slotBadge}>
                          Slot {uIdx + 1} · {STYLE_LABELS[styleNum]}
                        </span>
                        {isSwappedSlot ? <span className={styles.swapBadge}>Swapped in B</span> : null}
                      </div>
                      <div className={styles.memberName}>{vet ? vet.name : `Veteran #${vid}`}</div>
                      <div className={styles.metricRows}>
                        <div>
                          <span>Win %</span>
                          <strong>{fmtPct(baseEval.memberWins[uIdx], baseEval.races)}</strong>
                        </div>
                        <div>
                          <span>Top 3 %</span>
                          <strong>{fmtPct(baseEval.memberTop3[uIdx], baseEval.races)}</strong>
                        </div>
                        <div>
                          <span>HP Survived %</span>
                          <strong>{fmtPct(baseEval.memberHpSurvived[uIdx], baseEval.races)}</strong>
                        </div>
                        <div>
                          <span>Full Spurt %</span>
                          <strong>{fmtPct(baseEval.memberFullSpurt[uIdx], baseEval.races)}</strong>
                        </div>
                        <div>
                          <span>Unique Proc %</span>
                          <strong>{fmtPct(baseEval.memberUniqueProcs[uIdx], baseEval.races)}</strong>
                        </div>
                      </div>
                      {isSwappedSlot && swapEval ? (
                        <div className={styles.swapCompare}>
                          <div className={styles.swapCompareHead}>
                            vs. B: {swapVet ? swapVet.name : `Veteran #${swapEval.vetIds[uIdx]}`} (
                            {STYLE_LABELS[swapStyle ?? 1]})
                          </div>
                          <div className={styles.metricRows}>
                            <div>
                              <span>Win %</span>
                              <strong>{fmtPct(swapEval.memberWins[uIdx], swapEval.races)}</strong>
                            </div>
                            <div>
                              <span>HP Survived %</span>
                              <strong>{fmtPct(swapEval.memberHpSurvived[uIdx], swapEval.races)}</strong>
                            </div>
                            <div>
                              <span>Full Spurt %</span>
                              <strong>{fmtPct(swapEval.memberFullSpurt[uIdx], swapEval.races)}</strong>
                            </div>
                            <div>
                              <span>Unique Proc %</span>
                              <strong>{fmtPct(swapEval.memberUniqueProcs[uIdx], swapEval.races)}</strong>
                            </div>
                          </div>
                        </div>
                      ) : null}
                    </div>
                  );
                })}
              </div>

              <div className={styles.tableWrap}>
                <h3 className={styles.tableTitle}>Win % by Lobby Archetype</h3>
                <table className={styles.table}>
                  <thead>
                    <tr>
                      <th>Archetype</th>
                      <th>Races</th>
                      <th>Base (A) Win %</th>
                      {swapEval ? <th>Swap (B) Win %</th> : null}
                      {swapEval ? <th>Delta</th> : null}
                    </tr>
                  </thead>
                  <tbody>
                    {Object.entries(baseEval.winsByArchetype)
                      .sort((a, b) => b[1].races - a[1].races)
                      .map(([arch, stats]) => {
                        const swapStats = swapEval?.winsByArchetype[arch];
                        const aRate = stats.teamWins / Math.max(1, stats.races);
                        const bRate = swapStats ? swapStats.teamWins / Math.max(1, swapStats.races) : 0;
                        const delta = bRate - aRate;
                        return (
                          <tr key={arch}>
                            <td>{ARCHETYPE_LABELS[arch] ?? arch}</td>
                            <td>{stats.races}</td>
                            <td>
                              {fmtPct(stats.teamWins, stats.races)} ({stats.teamWins})
                            </td>
                            {swapEval ? (
                              <td>
                                {swapStats
                                  ? `${fmtPct(swapStats.teamWins, swapStats.races)} (${swapStats.teamWins})`
                                  : "-"}
                              </td>
                            ) : null}
                            {swapEval ? (
                              <td
                                className={
                                  delta > 0.0005 ? styles.deltaPos : delta < -0.0005 ? styles.deltaNeg : ""
                                }
                              >
                                {swapStats ? fmtDeltaPct(delta) : "-"}
                              </td>
                            ) : null}
                          </tr>
                        );
                      })}
                  </tbody>
                </table>
              </div>
            </div>
          ) : null}
        </>
      )}
    </section>
  );
}
