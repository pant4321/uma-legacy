import { wilsonCI95, type CmCompEval } from "../lib/cmTypes";
import type { CmProgress } from "../lib/cmWasmClient";
import { APTITUDE_LETTERS, type Veteran } from "../types";
import { GroupedVeteranSelect } from "./CmCustomOpponents";
import {
  ARCHETYPE_LABELS,
  STYLE_APT_KEYS,
  STYLE_LABELS,
  bestStyleForVeteran,
  fmtDeltaPct,
  fmtPct,
  partitionVeteransByCourse,
  type SlotConfig,
  type StyleNum,
} from "./cmUiUtils";
import { UmaIcon } from "./UmaIcon";
import styles from "./CmView.module.css";

interface Props {
  actions: React.ReactNode;
  slots: [SlotConfig, SlotConfig, SlotConfig] | null;
  onUpdateSlot: (idx: 0 | 1 | 2, patch: Partial<SlotConfig>) => void;
  swapEnabled: boolean;
  onToggleSwap: (checked: boolean) => void;
  swapSlotIndex: 0 | 1 | 2;
  onUpdateSwapSlotIndex: (idx: 0 | 1 | 2) => void;
  swapConfig: SlotConfig | null;
  onChangeSwapConfig: (next: SlotConfig) => void;
  sortedVeterans: Veteran[];
  vetById: Map<number, Veteran>;
  courseGround: number;
  courseDist: number;
  running: boolean;
  labProgress: CmProgress | null;
  runError: string | null;
  evalResults: CmCompEval[] | null;
}

export function CmLabPanel({
  actions,
  slots,
  onUpdateSlot,
  swapEnabled,
  onToggleSwap,
  swapSlotIndex,
  onUpdateSwapSlotIndex,
  swapConfig,
  onChangeSwapConfig,
  sortedVeterans,
  vetById,
  courseGround,
  courseDist,
  running,
  labProgress,
  runError,
  evalResults,
}: Props) {
  const baseEval = evalResults?.[0] ?? null;
  const swapEval = evalResults?.[1] ?? null;
  const baseWinRate = baseEval ? baseEval.teamWins / Math.max(1, baseEval.races) : 0;
  const swapWinRate = swapEval ? swapEval.teamWins / Math.max(1, swapEval.races) : 0;
  const baseCI = baseEval ? wilsonCI95(baseEval.teamWins, baseEval.races) : null;
  const swapCI = swapEval ? wilsonCI95(swapEval.teamWins, swapEval.races) : null;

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
    const grouped = partitionVeteransByCourse(options, courseGround, courseDist);
    const surfLetter = currentVet
      ? APTITUDE_LETTERS[courseGround === 2 ? currentVet.aptitudes.dirt : currentVet.aptitudes.turf] ?? "?"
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
            <GroupedVeteranSelect
              options={grouped}
              value={current.vetId}
              ariaLabel={`Slot ${idx + 1} veteran`}
              onChange={(vetId) => onUpdateSlot(idx, { vetId })}
            />
            <div className={styles.styleRow}>
              <span className={styles.smallLabel}>Style</span>
              <div className={styles.seg}>
                {([1, 2, 3, 4] as StyleNum[]).map((st) => (
                  <button
                    key={st}
                    type="button"
                    className={`${styles.segBtn} ${current.style === st ? styles.segOn : ""}`}
                    onClick={() => onUpdateSlot(idx, { style: st })}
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
    const grouped = partitionVeteransByCourse(options, courseGround, courseDist);
    const currentSwapVet = swapConfig ? vetById.get(swapConfig.vetId) : null;

    return (
      <div className={styles.swapBox}>
        <div className={styles.swapHeader}>
          <label className={styles.checkGroup}>
            <input
              type="checkbox"
              checked={swapEnabled}
              onChange={(e) => onToggleSwap(e.target.checked)}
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
                    onClick={() => onUpdateSwapSlotIndex(idx)}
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
            <GroupedVeteranSelect
              options={grouped}
              value={swapConfig.vetId}
              ariaLabel="Swap candidate veteran"
              onChange={(nextId) => {
                const v = vetById.get(nextId);
                onChangeSwapConfig({ vetId: nextId, style: v ? bestStyleForVeteran(v) : swapConfig.style });
              }}
            />
            <div className={styles.seg}>
              {([1, 2, 3, 4] as StyleNum[]).map((st) => (
                <button
                  key={st}
                  type="button"
                  className={`${styles.segBtn} ${swapConfig.style === st ? styles.segOn : ""}`}
                  onClick={() => onChangeSwapConfig({ ...swapConfig, style: st })}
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

  return (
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

      {actions}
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
                  <span className={styles.kpiSub}>Paired CRN</span>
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
                            {swapStats ? `${fmtPct(swapStats.teamWins, swapStats.races)} (${swapStats.teamWins})` : "-"}
                          </td>
                        ) : null}
                        {swapEval ? (
                          <td className={delta > 0.0005 ? styles.deltaPos : delta < -0.0005 ? styles.deltaNeg : ""}>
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
  );
}
