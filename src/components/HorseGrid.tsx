import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import type { AffinityTargetLike } from "../lib/affinity";
import type { EvaluatedVeteran } from "../lib/filter";
import { findBestPairs } from "../lib/pairs";
import type { FilterState, SortKey, SparkFocus, Veteran } from "../types";
import { FocusTabs } from "./FocusTabs";
import { HorseCard } from "./HorseCard";
import { PairList } from "./PairList";
import styles from "./HorseGrid.module.css";

const PAGE = 30;

type Props = {
  rows: EvaluatedVeteran[];
  allVeterans: Veteran[];
  total: number;
  filter: FilterState;
  effectiveTargetCharaId: number | null;
  partner: AffinityTargetLike | null;
  query: string;
  sort: SortKey;
  focus: SparkFocus;
  matchedKeys: Set<string>;
  onQuery: (query: string) => void;
  onSort: (sort: SortKey) => void;
  onFocus: (focus: SparkFocus) => void;
};

export function HorseGrid({
  rows,
  allVeterans,
  total,
  filter,
  effectiveTargetCharaId,
  partner,
  query,
  sort,
  focus,
  matchedKeys,
  onQuery,
  onSort,
  onFocus,
}: Props) {
  const [compact, setCompact] = useState(false);
  const [shown, setShown] = useState(PAGE);
  const [view, setView] = useState<"single" | "pairs">("single");
  const sentinel = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setShown(PAGE);
  }, [rows]);

  useEffect(() => {
    const node = sentinel.current;
    if (!node) return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        setShown((count) => Math.min(count + PAGE, rows.length));
      }
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, [rows.length]);

  const fixedPartner = useMemo(() => {
    if (!partner || !("id" in partner)) return null;
    return partner as Veteran;
  }, [partner]);

  const pairs = useMemo(() => {
    if (view !== "pairs") return [];
    return findBestPairs({
      targetCharaId: effectiveTargetCharaId ?? 0,
      veterans: allVeterans,
      filter,
      fixedPartner,
      minAffinity: filter.affinity?.minAffinity ?? 0,
      limit: 24,
    });
  }, [view, effectiveTargetCharaId, allVeterans, filter, fixedPartner]);

  const visible = rows.slice(0, shown);

  return (
    <section className={styles.wrap}>
      <div className={styles.head}>
        <label className={styles.search}>
          Search
          <input
            value={query}
            placeholder="Name, skill, spark, parent"
            onChange={(event) => onQuery(event.target.value)}
          />
        </label>
        <label className={styles.search}>
          Sort
          <select
            value={sort}
            title="Choose how matching veterans are ranked"
            onChange={(event) => onSort(event.target.value as SortKey)}
          >
            <option value="priorityScore">Best match (Priority score)</option>
            <option value="affinity">Affinity</option>
            <option value="whiteCount">Normal white ★ (all)</option>
            <option value="whiteParentCount">Normal white ★ (parent)</option>
            <option value="rankScore">Rank score</option>
            <option value="newest">Newest</option>
            <option value="oldest">Oldest</option>
            <option value="g1">G1 wins / saddles</option>
            <option value="speed">Speed</option>
            <option value="stamina">Stamina</option>
            <option value="power">Power</option>
            <option value="guts">Guts</option>
            <option value="wit">Wit</option>
          </select>
        </label>
        <p className={styles.count}>
          {rows.length} of {total} veterans
        </p>
      </div>
      <div className={styles.toolbarRow}>
        <div className={styles.focusRow}>
          <p className={styles.focusLabel}>View</p>
          <div className={styles.viewTabs} role="tablist" aria-label="Results view">
            <button
              type="button"
              role="tab"
              aria-selected={view === "single"}
              className={view === "single" ? styles.viewOn : ""}
              onClick={() => setView("single")}
            >
              Single Parents
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={view === "pairs"}
              className={view === "pairs" ? styles.viewOn : ""}
              onClick={() => setView("pairs")}
            >
              Best 2-Parent Pairs
            </button>
          </div>
        </div>

        {view === "single" ? (
          <div className={styles.focusRow}>
            <p className={styles.focusLabel}>Show sparks</p>
            <FocusTabs value={focus} onChange={onFocus} />
            <label className={styles.compact}>
              <input type="checkbox" checked={compact} onChange={(e) => setCompact(e.target.checked)} />
              Compact cards
            </label>
          </div>
        ) : null}
      </div>

      {view === "pairs" ? (
        <PairList pairs={pairs} hasTarget={Boolean(effectiveTargetCharaId)} />
      ) : visible.length === 0 ? (
        <p className={styles.empty}>No veterans match those filters.</p>
      ) : (
        <div className={styles.grid}>
          {visible.map((row, index) => (
            <Fragment key={row.veteran.id}>
              <HorseCard
                compact={compact}
                veteran={row.veteran}
                focus={focus}
                matchedKeys={matchedKeys}
                affinity={row.affinity}
                priority={row.priority}
                onFocus={onFocus}
              />
              {(index + 1) % 10 === 0 || index === visible.length - 1 ? (
                <a href="#top" className={styles.toTop}>Back to top ↑</a>
              ) : null}
            </Fragment>
          ))}
        </div>
      )}
      {view === "single" ? <div ref={sentinel} className={styles.sentinel} /> : null}
    </section>
  );
}
