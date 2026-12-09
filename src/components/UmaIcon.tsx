import { useMemo, useState } from "react";
import { characterIconFallbacks } from "../lib/names";
import styles from "./UmaIcon.module.css";

type Props = {
  cardId: number;
  name: string;
  size?: "sm" | "md" | "lg";
};

export function UmaIcon({ cardId, name, size = "md" }: Props) {
  const urls = useMemo(() => characterIconFallbacks(cardId), [cardId]);
  const [attempt, setAttempt] = useState<{ cardId: number; idx: number }>({ cardId, idx: 0 });
  const idx = attempt.cardId === cardId ? attempt.idx : 0;
  const src = urls[idx];
  const letter = name.trim().charAt(0).toUpperCase() || "?";

  if (!src) {
    return (
      <span className={`${styles.fallback} ${styles[size]}`} aria-hidden="true">
        {letter}
      </span>
    );
  }
  return (
    <img
      className={`${styles.img} ${styles[size]}`}
      src={src}
      alt=""
      loading="lazy"
      referrerPolicy="no-referrer"
      onError={() => setAttempt({ cardId, idx: idx + 1 })}
    />
  );
}
