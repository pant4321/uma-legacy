import { useMemo, useState } from "react";
import type { FactorOption } from "../lib/names";
import { newPriorityRule } from "../lib/filter";
import type { PriorityMode, PriorityRule, SortKey } from "../types";
import styles from "./PrioritySection.module.css";

type Props = {
  rules: PriorityRule[];
  whites: FactorOption[];
  sort: SortKey;
  onChange: (next: PriorityRule[]) => void;
  onSortScore: () => void;
};

const MODE_LABELS: { id: PriorityMode; label: string; hint: string }[] = [
  { id: "optional", label: "Optional white", hint: "Require at least 1 match (parent/GPs), rank by priority" },
  { id: "optionalMain", label: "Optional main", hint: "Require at least 1 match on Main parent, rank by priority" },
  { id: "lineage", label: "Lineage white", hint: "No filter; weighted score by tree depth & priority" },
];

function PriorityRow({
  rule,
  whites,
  onPatch,
  onRemove,
}: {
  rule: PriorityRule;
  whites: FactorOption[];
  onPatch: (patch: Partial<PriorityRule>) => void;
  onRemove: () => void;
}) {
  const [text, setText] = useState("");
  const [open, setOpen] = useState(false);
  const query = open ? text : rule.kind || text;

  const hits = useMemo(() => {
    const q = query.trim().toLowerCase();
    return whites
      .filter((row) => !q || row.name.toLowerCase().includes(q))
      .slice(0, 14);
  }, [whites, query]);

  return (
    <div className={styles.row}>
      <select
        className={styles.modeSelect}
        aria-label="Priority rule mode"
        value={rule.mode}
        onChange={(e) => onPatch({ mode: e.target.value as PriorityMode })}
      >
        {MODE_LABELS.map((m) => (
          <option key={m.id} value={m.id}>
            {m.label}
          </option>
        ))}
      </select>

      <div className={styles.search}>
        <input
          value={query}
          placeholder="Search white, race, or scenario spark..."
          aria-label="Priority spark name"
          autoFocus={!rule.kind}
          onFocus={() => {
            setOpen(true);
            setText(rule.kind);
          }}
          onBlur={() => setTimeout(() => setOpen(false), 120)}
          onChange={(e) => {
            setText(e.target.value);
            setOpen(true);
          }}
        />
        {open && hits.length > 0 ? (
          <ul className={styles.menu} role="listbox">
            {hits.map((opt) => (
              <li key={`${opt.type}:${opt.name}`}>
                <button
                  type="button"
                  onMouseDown={(e) => {
                    e.preventDefault();
                    onPatch({ kind: opt.name, type: opt.type as PriorityRule["type"] });
                    setText(opt.name);
                    setOpen(false);
                  }}
                >
                  {opt.name}
                </button>
              </li>
            ))}
          </ul>
        ) : null}
      </div>

      <label className={styles.miniField} title="Lower number = higher priority tier (0 beats 1)">
        Prio
        <input
          type="number"
          min={0}
          max={9}
          value={rule.priority}
          onChange={(e) =>
            onPatch({ priority: Math.max(0, Math.min(9, Math.trunc(Number(e.target.value) || 0))) })
          }
        />
      </label>

      <label className={styles.miniField} title="Minimum stars across the selected slots">
        Min ★
        <input
          type="number"
          min={1}
          max={9}
          value={rule.minStars}
          onChange={(e) =>
            onPatch({ minStars: Math.max(1, Math.min(9, Math.trunc(Number(e.target.value) || 1))) })
          }
        />
      </label>

      <button type="button" className={styles.removeBtn} onClick={onRemove} aria-label="Remove priority skill">
        ×
      </button>
    </div>
  );
}

export function PrioritySection({ rules, whites, sort, onChange, onSortScore }: Props) {
  function add(mode: PriorityMode) {
    onChange([...rules, newPriorityRule(mode, mode === "lineage" ? 1 : 0)]);
  }

  function patch(id: string, delta: Partial<PriorityRule>) {
    onChange(rules.map((r) => (r.id === id ? { ...r, ...delta } : r)));
  }

  function remove(id: string) {
    onChange(rules.filter((r) => r.id !== id));
  }

  return (
    <section className={styles.box}>
      <div className={styles.head}>
        <div>
          <h3>Priority Skills (Optional &amp; Lineage Whites)</h3>
          <p className={styles.sub}>
            Optional requires ≥1 match and scores by priority tier (0 &gt; 1 &gt; 2). Lineage adds weighted tree-depth score without filtering out zero hits.
          </p>
        </div>
        {rules.length > 0 && sort !== "priorityScore" ? (
          <button type="button" className={styles.sortBtn} onClick={onSortScore}>
            Sort by Match Score
          </button>
        ) : null}
      </div>

      {rules.length > 0 ? (
        <div className={styles.rows}>
          {rules.map((rule) => (
            <PriorityRow
              key={rule.id}
              rule={rule}
              whites={whites}
              onPatch={(delta) => patch(rule.id, delta)}
              onRemove={() => remove(rule.id)}
            />
          ))}
        </div>
      ) : null}

      <div className={styles.addRow}>
        <button type="button" className={styles.addBtn} onClick={() => add("optional")}>
          + Optional white (P0)
        </button>
        <button type="button" className={styles.addBtn} onClick={() => add("optionalMain")}>
          + Optional main white (P0)
        </button>
        <button type="button" className={styles.addBtn} onClick={() => add("lineage")}>
          + Lineage white (P1)
        </button>
      </div>
    </section>
  );
}
