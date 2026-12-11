import { wilsonCI95, type CmCompEval, type CmOptimizeProgress, type CmOptimizeResult } from "../lib/cmTypes";
import type { Veteran } from "../types";
import { GroupedVeteranSelect } from "./CmCustomOpponents";
import {
  ROLE_LABELS,
  STYLE_LABELS,
  fmtPct,
  partitionVeteransByCourse,
  type LockDraft,
  type StyleNum,
} from "./cmUiUtils";
import { UmaIcon } from "./UmaIcon";
import styles from "./CmView.module.css";

interface Props {
  lockOpen: boolean;
  locks: [LockDraft, LockDraft];
  onChangeLocks: (next: [LockDraft, LockDraft]) => void;
  sortedVeterans: Veteran[];
  vetById: Map<number, Veteran>;
  courseGround: number;
  courseDist: number;
  running: boolean;
  optProgress: CmOptimizeProgress | null;
  runError: string | null;
  optResult: CmOptimizeResult | null;
  onSendCompToLab: (ev: CmCompEval) => void;
}

export function CmOptimizerPanel({
  lockOpen,
  locks,
  onChangeLocks,
  sortedVeterans,
  vetById,
  courseGround,
  courseDist,
  running,
  optProgress,
  runError,
  optResult,
  onSendCompToLab,
}: Props) {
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
    <>
      {sortedVeterans.length < 3 ? (
        <div className={styles.warnBanner}>
          Load at least 3 distinct characters in your roster to run the CM Team Optimizer.
        </div>
      ) : lockOpen ? (
        <div className={styles.sectionBox}>
          <div className={styles.sectionHeader}>
            <span className={styles.sectionTitle}>Locked Slots (0-2)</span>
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
              const grouped = partitionVeteransByCourse(options, courseGround, courseDist);
              return (
                <div key={idx} className={styles.lockItem}>
                  <label className={styles.checkGroup}>
                    <input
                      type="checkbox"
                      checked={lock.enabled}
                      onChange={(e) => {
                        const copy: [LockDraft, LockDraft] = [{ ...locks[0] }, { ...locks[1] }];
                        copy[idx].enabled = e.target.checked;
                        onChangeLocks(copy);
                      }}
                    />
                    <span>Lock Slot {idx + 1}</span>
                  </label>
                  {lock.enabled ? (
                    <>
                      <GroupedVeteranSelect
                        options={grouped}
                        value={lock.vetId}
                        ariaLabel={`Lock slot ${idx + 1} veteran`}
                        onChange={(vetId) => {
                          const copy: [LockDraft, LockDraft] = [{ ...locks[0] }, { ...locks[1] }];
                          copy[idx].vetId = vetId;
                          onChangeLocks(copy);
                        }}
                      />
                      <select
                        className={styles.selectInput}
                        aria-label={`Lock slot ${idx + 1} style`}
                        value={lock.style}
                        onChange={(e) => {
                          const copy: [LockDraft, LockDraft] = [{ ...locks[0] }, { ...locks[1] }];
                          copy[idx].style = Number(e.target.value) as 0 | StyleNum;
                          onChangeLocks(copy);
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
      ) : null}

      {running && optProgress ? (
        <div className={styles.progressBox}>
          <div className={styles.progressRow}>
            <span>
              {optProgress.label}
              {optProgress.bestWinRate !== undefined
                ? ` · best ${(optProgress.bestWinRate * 100).toFixed(1)}%`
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
                      onClick={() => onSendCompToLab(comp)}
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

          <details className={styles.detailsBox}>
            <summary className={styles.detailsSummary}>
              Screening details · {optResult.screen.aces.length} aces, {optResult.screen.supports.length} supports ·{" "}
              {(optResult.elapsedMs / 1000).toFixed(1)}s
            </summary>
            <div className={styles.poolSummary}>
              <span>
                Screened {optResult.screen.screenedPairs} builds from {optResult.screen.totalVeterans} veterans · tested{" "}
                {optResult.totalCompsTested} comps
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
          </details>
        </div>
      ) : null}
    </>
  );
}
