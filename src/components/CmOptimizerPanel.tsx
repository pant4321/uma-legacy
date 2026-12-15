import { useMemo, useState } from "react";
import { generateCmCandidateComps } from "../lib/cmOptimizer";
import bundledSkillsRaw from "../data/skills.json";
import { cmGapMargin95, wilsonCI95, type CmCompEval, type CmOptimizeProgress, type CmOptimizeResult } from "../lib/cmTypes";
import { APTITUDE_LETTERS, type Skill, type Veteran } from "../types";
import { GroupedVeteranSelect } from "./CmCustomOpponents";
import {
  ROLE_LABELS,
  STYLE_APT_KEYS,
  STYLE_LABELS,
  fmtPct,
  partitionVeteransByCourse,
  type LockDraft,
  type StyleNum,
} from "./cmUiUtils";
import { UmaIcon } from "./UmaIcon";
import styles from "./CmView.module.css";

type BundledSkillEntry = { name?: string; iconId?: number };
const BUNDLED_SKILLS = bundledSkillsRaw as Record<string, BundledSkillEntry>;

function skillBadgeKind(sk: Skill): "unique" | "gold" | "white" {
  if (sk.id < 200000) return "unique";
  if (sk.id >= 100000000) return "gold";
  const iconId = BUNDLED_SKILLS[String(sk.id)]?.iconId ?? 0;
  if (iconId > 0 && iconId % 10 === 2) return "gold";
  return "white";
}

function distAptKey(distM: number): { label: string; apt: (v: Veteran) => number } {
  if (distM <= 1400) return { label: "Short", apt: (v) => v.aptitudes.short };
  if (distM <= 1800) return { label: "Mile", apt: (v) => v.aptitudes.mile };
  if (distM <= 2400) return { label: "Med", apt: (v) => v.aptitudes.middle };
  return { label: "Long", apt: (v) => v.aptitudes.long };
}

function SearchTrace({ trace, screen, vetById }: {
  screen: CmOptimizeResult["screen"];
  trace: NonNullable<CmOptimizeResult["trace"]>;
  vetById: Map<number, Veteran>;
}) {
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [includeSkipped, setIncludeSkipped] = useState(false);
  // Reconstruct the preliminary list on demand instead of persisting thousands of teams.
  const skipped = useMemo(() => {
    if (!open || !includeSkipped) return [];
    const key = (c: { vetIds: number[]; styles: number[] }) => c.vetIds.join() + ":" + c.styles.join();
    const tested = new Set(trace.teams.map(key));
    return generateCmCandidateComps(screen, trace.locked, Infinity).flatMap((c, index) =>
      tested.has(key(c)) ? [] : [{ ...c, id: "skip_" + index, source: "Skipped · preliminary rank #" + (index + 1), rounds: [] }]);
  }, [screen, trace, open, includeSkipped]);
  const words = query.toLowerCase().trim().split(/\s+/);
  const rows = open ? [...trace.teams, ...skipped].map(team => {
    const labels = team.vetIds.map((id, i) => {
      const v = vetById.get(id);
      return `${v?.name ?? id} · ${v?.rankScore ?? ""} · ${STYLE_LABELS[team.styles[i]]}`;
    });
    return { team, labels };
  }).filter(({ team, labels }) => {
    const text = [...labels, ...team.vetIds].join(" ").toLowerCase().replaceAll(",", "");
    return words.every(w => text.includes(w.replaceAll(",", "")));
  }) : [];

  return (
    <details className={styles.detailsBox} onToggle={e => setOpen(e.currentTarget.open)}>
      <summary className={styles.detailsSummary}>Search trace · {trace.teams.length} teams tested</summary>
      {open && <>
        <p className={styles.sectionHint}>
          {trace.snapshot} · {trace.tier} · {trace.customTeams ? `${trace.customTeams} custom teams` : trace.lobby}
          {trace.parfait ? " · Great mood" : " · Random mood"} · {trace.screenSeeds} screening races per build/style
        </p>
        <p className={styles.sectionHint}>
          Search by name, rating, ID or style. Each round shows rank and wins. The last round shown is where
          the team finished. Round 2 reserves places for distinct trios and rechecks the strongest full style grid.
        </p>
        <input type="search" value={query} onChange={e => setQuery(e.target.value)}
          className={styles.selectInput} aria-label="Filter search trace" placeholder="e.g. Grass Rudolf" />
        <a className={styles.traceDownload} download="cm-search-trace.json"
          href={`data:application/json;charset=utf-8,${encodeURIComponent(JSON.stringify(trace))}`}>
          Save trace
        </a>
        <label className={styles.checkGroup}>
          <input type="checkbox" checked={includeSkipped} onChange={e => setIncludeSkipped(e.target.checked)} />
          Include generated teams skipped before simulation
        </label>
        <div className={styles.traceList}>
          {!rows.length && <p>No matching teams. Try fewer names or omit the style.</p>}
          {rows.length > 200 && <p>Showing the first 200 of {rows.length} matches. Narrow the search to see more.</p>}
          {rows.slice(0, 200).map(({ team, labels }) => (
            <div key={team.id}>
              <strong>{team.source === "initial" ? "Initial selection" : team.source === "refinement" ? "Debuffer refinement" : team.source}</strong>
              {labels.map(label => <div key={label}>{label}</div>)}
              {team.rounds.map((r, i) => (
                <div key={i}>Round {i + 1} · {r.stopped ? "Stopped early" : "#" + r.rank} · {r.wins}/{r.races} wins ({fmtPct(r.wins, r.races)})</div>
              ))}
            </div>
          ))}
        </div>
      </>}
    </details>
  );
}

interface Props {
  actions: React.ReactNode;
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
  actions,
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
  const [expandedKeys, setExpandedKeys] = useState<Record<string, boolean>>({});

  function toggleMember(key: string) {
    setExpandedKeys((prev) => ({ ...prev, [key]: !prev[key] }));
  }

  function toggleCompAll(comp: CmCompEval) {
    const keys = comp.vetIds.map((vid) => `${comp.id}:${vid}`);
    const allOpen = keys.every((k) => expandedKeys[k]);
    setExpandedKeys((prev) => {
      const next = { ...prev };
      for (const k of keys) next[k] = !allOpen;
      return next;
    });
  }

  const distInfo = distAptKey(courseDist);
  const surfLabel = courseGround === 2 ? "Dirt" : "Turf";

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

      {actions}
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
              const leader = optResult.topComps[0];
              const gap = (leader.teamWins - comp.teamWins) / comp.races;
              const margin = cmGapMargin95(comp.races, optResult.topComps.length);
              const ci = wilsonCI95(comp.teamWins, comp.races);
              const allExpanded = comp.vetIds.every((vid) => expandedKeys[`${comp.id}:${vid}`]);
              const memberOrder = [0, 1, 2].sort(
                (a, b) =>
                  comp.memberWins[b] - comp.memberWins[a] ||
                  comp.memberTop3[b] - comp.memberTop3[a] ||
                  (vetById.get(comp.vetIds[b])?.rankScore ?? 0) -
                    (vetById.get(comp.vetIds[a])?.rankScore ?? 0),
              );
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
                      {rankIdx > 0 && comp.races > 0 && leader.races === comp.races && (
                        <span className={styles.kpiSub} title="Conservative 95% simultaneous bounds across all finalist pairs using shared simulation seeds.">
                          Gap to #1 · {(gap * 100).toFixed(1)} ± {(margin * 100).toFixed(1)} percentage points
                          {gap > margin ? " · Clear lead for #1" : " · Inconclusive at 95%"}
                        </span>
                      )}
                    </div>
                    <div className={styles.compCardActions}>
                      <button
                        type="button"
                        className={styles.ghostBtn}
                        onClick={() => toggleCompAll(comp)}
                      >
                        {allExpanded ? "Hide details" : "Stats & skills"}
                      </button>
                      <button
                        type="button"
                        className={styles.ghostBtn}
                        onClick={() => onSendCompToLab(comp)}
                      >
                        Open in A/B Lab
                      </button>
                    </div>
                  </div>

                  <div className={styles.compMembers}>
                    {memberOrder.map((uIdx) => {
                      const vid = comp.vetIds[uIdx];
                      const v = vetById.get(vid);
                      const st = comp.styles[uIdx] as StyleNum;
                      const mKey = `${comp.id}:${vid}`;
                      const isOpen = Boolean(expandedKeys[mKey]);
                      const surfApt = v
                        ? APTITUDE_LETTERS[courseGround === 2 ? v.aptitudes.dirt : v.aptitudes.turf] ?? "?"
                        : "?";
                      const distApt = v ? APTITUDE_LETTERS[distInfo.apt(v)] ?? "?" : "?";
                      const styleApt = v ? APTITUDE_LETTERS[v.aptitudes[STYLE_APT_KEYS[st]]] ?? "?" : "?";

                      return (
                        <div key={vid} className={styles.compMemberChip}>
                          <div className={styles.compMemberMain}>
                            {v ? <UmaIcon cardId={v.cardId} name={v.name} size="sm" /> : null}
                            <div className={styles.compMemberMeta}>
                              <div className={styles.compMemberTitleRow}>
                                <span className={styles.compMemberName}>{v ? v.name : `Veteran #${vid}`}</span>
                                {v ? (
                                  <span
                                    className={styles.ratingBadge}
                                    title="In-game evaluation rating (rankScore)"
                                  >
                                    {v.rankScore.toLocaleString()} <small>RTG</small>
                                  </span>
                                ) : null}
                              </div>
                              <span className={styles.compMemberStats}>
                                <span className={styles.rolePill}>{STYLE_LABELS[st]}</span>{" "}
                                Win {fmtPct(comp.memberWins[uIdx], comp.races)} · Top3{" "}
                                {fmtPct(comp.memberTop3[uIdx], comp.races)} · HP{" "}
                                {fmtPct(comp.memberHpSurvived[uIdx], comp.races)}
                              </span>
                              {v ? (
                                <button
                                  type="button"
                                  className={styles.memberToggleBtn}
                                  onClick={() => toggleMember(mKey)}
                                  aria-expanded={isOpen}
                                >
                                  {isOpen ? "▴ Hide details" : `▾ Stats & skills (${v.skills.length})`}
                                </button>
                              ) : null}
                            </div>
                          </div>

                          {v && isOpen ? (
                            <div className={styles.memberDetails}>
                              <div className={styles.statGrid}>
                                <span>Spd <strong>{v.speed}</strong></span>
                                <span>Sta <strong>{v.stamina}</strong></span>
                                <span>Pow <strong>{v.power}</strong></span>
                                <span>Gut <strong>{v.guts}</strong></span>
                                <span>Wit <strong>{v.wit}</strong></span>
                              </div>
                              <div className={styles.aptRow}>
                                <span>{surfLabel} <strong>{surfApt}</strong></span>
                                <span>{distInfo.label} <strong>{distApt}</strong></span>
                                <span>{STYLE_LABELS[st]} <strong>{styleApt}</strong></span>
                                <span>Spurt <strong>{fmtPct(comp.memberFullSpurt[uIdx], comp.races)}</strong></span>
                                <span>Unique <strong>{fmtPct(comp.memberUniqueProcs[uIdx], comp.races)}</strong></span>
                              </div>
                              <ul className={styles.skillList}>
                                {v.skills.map((sk, skIdx) => {
                                  const kind = skillBadgeKind(sk);
                                  const displayName =
                                    sk.name?.trim() ||
                                    BUNDLED_SKILLS[String(sk.id)]?.name ||
                                    `Skill #${sk.id}`;
                                  return (
                                    <li key={`${sk.id}-${skIdx}`} className={styles.skillItem}>
                                      <span className={`${styles.skillName} ${styles[`skill_${kind}`]}`}>
                                        {displayName}
                                      </span>
                                      <span className={styles.skillLevel}>Lv.{sk.level}</span>
                                    </li>
                                  );
                                })}
                              </ul>
                            </div>
                          ) : null}
                        </div>
                      );
                    })}
                  </div>

                  {comp.altStyles && comp.altStyles.length > 0 ? (
                    <div className={styles.altStylesLine}>
                      Other tested styles:{" "}
                      {comp.altStyles
                        .map((alt) => `${memberOrder.map((uIdx) => STYLE_LABELS[alt.styles[uIdx] as StyleNum]).join("/")} (${fmtPct(alt.teamWins, alt.races)}${alt.round ? ` ${alt.round}` : ""})`)
                        .join(" · ")}
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>

          {optResult.trace && <SearchTrace trace={optResult.trace} screen={optResult.screen} vetById={vetById} />}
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
