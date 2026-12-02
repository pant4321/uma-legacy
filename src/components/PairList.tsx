import { formatInheritPct } from "../lib/inherit";
import type { PairRecommendation } from "../lib/pairs";
import { UmaIcon } from "./UmaIcon";
import styles from "./PairList.module.css";

type Props = {
  pairs: PairRecommendation[];
  hasTarget: boolean;
};

export function PairList({ pairs, hasTarget }: Props) {
  if (pairs.length === 0) {
    return (
      <p className={styles.empty}>
        No valid distinct-character parent pairs match your current filters.
      </p>
    );
  }

  return (
    <div className={styles.wrap}>
      {!hasTarget ? (
        <p className={styles.notice}>
          Tip: Select a <strong>Target Uma</strong> above to score true 2-parent inheritance affinity (target + GP + G1 race overlap).
        </p>
      ) : null}
      <div className={styles.grid}>
        {pairs.map((rec, idx) => (
          <article key={`${rec.p1.id}-${rec.p2.id}`} className={styles.card}>
            <header className={styles.head}>
              <span className={styles.rankBadge}>#{idx + 1}</span>
              <span className={styles.scoreBadge}>Score {rec.combinedScore}</span>
              {hasTarget ? (
                <span
                  className={`${styles.affinityBadge} ${
                    rec.affinity.total >= 151 ? styles.affBest : rec.affinity.total >= 51 ? styles.affGood : ""
                  }`}
                  title={`Single P1: ${rec.affinity.singleTotal}, P2 + P1×P2 + G1s: +${rec.affinity.partnerTotal}`}
                >
                  {rec.affinity.grade} Affinity {rec.affinity.total}
                </span>
              ) : null}
              <span className={styles.whiteSummary}>
                Whites {rec.whiteCount} · {rec.whiteStars}★
              </span>
            </header>

            <div className={styles.parentsRow}>
              <div className={styles.parent}>
                <UmaIcon cardId={rec.p1.cardId} name={rec.p1.name} size="sm" />
                <div>
                  <strong>{rec.p1.name}</strong>
                  <p>
                    {rec.p1.rankScore.toLocaleString()} · G1 {rec.p1.g1WinCount ?? rec.p1.winSaddleCount} ·{" "}
                    {rec.p1.whiteCount}w ({rec.p1.whiteStars}★)
                  </p>
                </div>
              </div>
              <span className={styles.plus}>+</span>
              <div className={styles.parent}>
                <UmaIcon cardId={rec.p2.cardId} name={rec.p2.name} size="sm" />
                <div>
                  <strong>{rec.p2.name}</strong>
                  <p>
                    {rec.p2.rankScore.toLocaleString()} · G1 {rec.p2.g1WinCount ?? rec.p2.winSaddleCount} ·{" "}
                    {rec.p2.whiteCount}w ({rec.p2.whiteStars}★)
                  </p>
                </div>
              </div>
            </div>

            <div className={styles.chips}>
              {rec.blueSummary.map((b) => (
                <span key={`b-${b.name}`} className={`${styles.chip} ${styles.blue}`}>
                  {b.stars}★ {b.name}
                </span>
              ))}
              {rec.pinkSummary.map((p) => (
                <span key={`p-${p.name}`} className={`${styles.chip} ${styles.pink}`}>
                  {p.stars}★ {p.name}
                </span>
              ))}
            </div>

            {rec.matchedPriorities.length > 0 ? (
              <div className={styles.prioSection}>
                <p className={styles.prioLabel}>Matched priority whites (2-parent proc chance)</p>
                <div className={styles.chips}>
                  {rec.matchedPriorities.map((hit) => (
                    <span key={`${hit.priority}:${hit.kind}`} className={`${styles.chip} ${styles.prioChip}`}>
                      P{hit.priority} · {hit.totalStars}★ {hit.kind} ({formatInheritPct(hit.inheritPct)})
                    </span>
                  ))}
                </div>
              </div>
            ) : null}
          </article>
        ))}
      </div>
    </div>
  );
}
