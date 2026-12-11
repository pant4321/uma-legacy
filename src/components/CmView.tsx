import { useEffect, useMemo, useRef, useState } from "react";
import {
  computeStyleMix,
  wilsonCI95,
  type CmComp,
  type CmCompEval,
  type CmLobbyFilter,
  type CmPreset,
  type CmTier,
} from "../lib/cmTypes";
import { fetchCmPreset, runCmEvalLab, type CmProgress } from "../lib/cmWasmClient";
import { APTITUDE_LETTERS, type Aptitudes, type Veteran } from "../types";
import { UmaIcon } from "./UmaIcon";
import styles from "./CmView.module.css";

type StyleNum = 1 | 2 | 3 | 4;
type SlotConfig = { vetId: number; style: StyleNum };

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

function fmtPct(num: number, den: number): string {
  if (den <= 0) return "0.0%";
  return `${((num / den) * 100).toFixed(1)}%`;
}

function fmtDeltaPct(delta: number): string {
  const pct = delta * 100;
  const sign = pct > 0 ? "+" : "";
  return `${sign}${pct.toFixed(1)}%`;
}

type Props = {
  veterans: Veteran[];
  apiOrigin: string;
};

export function CmView({ veterans, apiOrigin }: Props) {
  const [preset, setPreset] = useState<CmPreset | null>(null);
  const [presetLoading, setPresetLoading] = useState(true);
  const [presetError, setPresetError] = useState<string | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);

  const [tier, setTier] = useState<CmTier>("graded_a");
  const [lobbyFilter, setLobbyFilter] = useState<CmLobbyFilter>("all");
  const [parfait, setParfait] = useState(true);
  const [races, setRaces] = useState(1000);

  const [slots, setSlots] = useState<[SlotConfig, SlotConfig, SlotConfig] | null>(() =>
    defaultThreeSlots(veterans, 1),
  );
  const [swapEnabled, setSwapEnabled] = useState(false);
  const [swapSlotIndex, setSwapSlotIndex] = useState<0 | 1 | 2>(0);
  const [swapConfig, setSwapConfig] = useState<SlotConfig | null>(null);

  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<CmProgress | null>(null);
  const [runError, setRunError] = useState<string | null>(null);
  const [evalResults, setEvalResults] = useState<CmCompEval[] | null>(null);
  const runSeqRef = useRef(0);

  useEffect(() => {
    let cancelled = false;
    setPresetLoading(true);
    setPresetError(null);
    fetchCmPreset("current", apiOrigin)
      .then((loaded) => {
        if (cancelled) return;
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

  const sortedVeterans = useMemo(
    () => [...veterans].sort((a, b) => b.rankScore - a.rankScore),
    [veterans],
  );
  const vetById = useMemo(() => new Map(veterans.map((v) => [v.id, v])), [veterans]);

  // Reset slots cleanly when the loaded roster changes
  useEffect(() => {
    const next = defaultThreeSlots(veterans, preset?.meta.ground ?? 1);
    setSlots(next);
    setSwapConfig(null);
    setSwapEnabled(false);
    setEvalResults(null);
    setRunError(null);
  }, [veterans, preset?.meta.ground]);

  const styleMix = useMemo(
    () => (preset ? computeStyleMix(preset, tier) : null),
    [preset, tier],
  );

  // Pick a sensible default swap candidate whenever swap is enabled without one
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

  async function handleRun() {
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

    const seq = ++runSeqRef.current;
    setRunning(true);
    setRunError(null);
    setProgress({ doneRaces: 0, totalRaces: races, label: "Starting CM simulation…", pct: 3 });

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
        },
        (p) => {
          if (runSeqRef.current === seq) setProgress(p);
        },
      );
      if (runSeqRef.current !== seq) return;
      setEvalResults(out);
      setRunning(false);
      setProgress(null);
    } catch (err) {
      if (runSeqRef.current !== seq) return;
      setRunning(false);
      setProgress(null);
      setRunError(err instanceof Error ? err.message : "Failed to run CM simulation.");
    }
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
      <div key={idx} className={styles.slotCard}>
        <div className={styles.slotHeader}>
          <span className={styles.slotTitle}>Slot {idx + 1}</span>
          {currentVet ? (
            <span className={styles.slotMeta}>
              {currentVet.rankScore.toLocaleString()} RTG · Surf {surfLetter} · {STYLE_LABELS[current.style]} {styleLetter}
            </span>
          ) : null}
        </div>
        <div className={styles.slotBody}>
          {currentVet ? <UmaIcon cardId={currentVet.cardId} name={currentVet.name} size="sm" /> : null}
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

  return (
    <section className={styles.wrap} aria-label="Champions Meeting Lab">
      <div className={styles.presetBar}>
        {presetLoading ? (
          <span className={styles.presetMeta}>Loading active Champions Meeting preset…</span>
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
              <strong className={styles.presetName}>
                CM{preset.meta.cmId} · {preset.meta.name}
              </strong>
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
                  setEvalResults(null);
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
            onChange={(e) => {
              setLobbyFilter(e.target.value as CmLobbyFilter);
              setEvalResults(null);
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
              setEvalResults(null);
            }}
          />
          <span>{tier === "finals" ? "Great mood (Finals)" : "Parfait (Great mood)"}</span>
        </label>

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

        <button
          type="button"
          className={styles.runBtn}
          disabled={!preset || !slots || running}
          onClick={() => void handleRun()}
        >
          {running ? <span className={styles.spinner} aria-hidden="true" /> : null}
          {running
            ? "Simulating…"
            : swapEnabled && swapConfig
              ? `Compare A/B (${races.toLocaleString()} races)`
              : `Evaluate Team (${races.toLocaleString()} races)`}
        </button>
      </div>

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

      {running && progress ? (
        <div className={styles.progressBox}>
          <div className={styles.progressRow}>
            <span>{progress.label}</span>
            <strong>{progress.pct}%</strong>
          </div>
          <div className={styles.progressTrack}>
            <div className={styles.progressFill} style={{ width: `${progress.pct}%` }} />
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
            {[0, 1, 2].map((i) => {
              const baseVet = vetById.get(baseEval.vetIds[i]);
              const isSwappedSlot = Boolean(swapEval && i === swapSlotIndex);
              const swapVet = isSwappedSlot && swapEval ? vetById.get(swapEval.vetIds[i]) : null;
              const n = Math.max(1, baseEval.races);
              return (
                <article
                  key={i}
                  className={`${styles.memberCard} ${isSwappedSlot ? styles.memberCardSwap : ""}`}
                >
                  <div className={styles.memberHead}>
                    <span className={styles.slotTitle}>
                      Slot {i + 1} · {STYLE_LABELS[(baseEval.styles[i] as StyleNum) ?? 1]}
                    </span>
                    {isSwappedSlot ? <span className={styles.swapBadge}>A/B SWAPPED</span> : null}
                  </div>
                  <div className={styles.memberName}>{baseVet?.name ?? `ID ${baseEval.vetIds[i]}`}</div>
                  <div className={styles.metricRows}>
                    <div>
                      <span>Win %</span>
                      <strong>{fmtPct(baseEval.memberWins[i], n)}</strong>
                    </div>
                    <div>
                      <span>Top-3 %</span>
                      <strong>{fmtPct(baseEval.memberTop3[i], n)}</strong>
                    </div>
                    <div>
                      <span>Unique Proc</span>
                      <strong>{fmtPct(baseEval.memberUniqueProcs[i], n)}</strong>
                    </div>
                    <div>
                      <span>HP Survived</span>
                      <strong>{fmtPct(baseEval.memberHpSurvived[i], n)}</strong>
                    </div>
                    <div>
                      <span>Full Spurt</span>
                      <strong>{fmtPct(baseEval.memberFullSpurt[i], n)}</strong>
                    </div>
                  </div>

                  {isSwappedSlot && swapEval ? (
                    <div className={styles.swapCompare}>
                      <div className={styles.swapCompareHead}>
                        vs. B: {swapVet?.name ?? `ID ${swapEval.vetIds[i]}`} (
                        {STYLE_LABELS[(swapEval.styles[i] as StyleNum) ?? 1]})
                      </div>
                      <div className={styles.metricRows}>
                        <div>
                          <span>Win %</span>
                          <strong>
                            {fmtPct(swapEval.memberWins[i], n)} (
                            {fmtDeltaPct((swapEval.memberWins[i] - baseEval.memberWins[i]) / n)})
                          </strong>
                        </div>
                        <div>
                          <span>Top-3 %</span>
                          <strong>{fmtPct(swapEval.memberTop3[i], n)}</strong>
                        </div>
                        <div>
                          <span>Unique Proc</span>
                          <strong>
                            {fmtPct(swapEval.memberUniqueProcs[i], n)} (
                            {fmtDeltaPct((swapEval.memberUniqueProcs[i] - baseEval.memberUniqueProcs[i]) / n)})
                          </strong>
                        </div>
                        <div>
                          <span>HP Survived</span>
                          <strong>
                            {fmtPct(swapEval.memberHpSurvived[i], n)} (
                            {fmtDeltaPct((swapEval.memberHpSurvived[i] - baseEval.memberHpSurvived[i]) / n)})
                          </strong>
                        </div>
                        <div>
                          <span>Full Spurt</span>
                          <strong>{fmtPct(swapEval.memberFullSpurt[i], n)}</strong>
                        </div>
                      </div>
                    </div>
                  ) : null}
                </article>
              );
            })}
          </div>

          <div className={styles.tableWrap}>
            <h3 className={styles.tableTitle}>Win % by Opponent Lobby Archetype</h3>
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
                            {swapStats ? `${fmtPct(swapStats.teamWins, swapStats.races)} (${swapStats.teamWins})` : "—"}
                          </td>
                        ) : null}
                        {swapEval ? (
                          <td className={delta > 0.0005 ? styles.deltaPos : delta < -0.0005 ? styles.deltaNeg : ""}>
                            {swapStats ? fmtDeltaPct(delta) : "—"}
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
    </section>
  );
}
