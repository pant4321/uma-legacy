import { useMemo, useState } from "react";
import type { FactorOption } from "../lib/names";
import { allCharacters, characterName, uniqueFactorsByTypes } from "../lib/names";
import {
  addGroup,
  describeNode,
  emptyAffinity,
  emptyExtras,
  emptyFilter,
  emptyNode,
  removeGroup,
  updateGroup,
} from "../lib/filter";
import { allScenarios } from "../lib/races";
import { BLUE_KINDS, PINK_KINDS, ANY_FACTOR } from "../lib/sparks";
import { filterToUql, uqlToFilter, type UqlDiagnostic } from "../lib/uql";
import type {
  FilterState,
  JoinMode,
  NodeFilter,
  QueryMode,
  SparkGroup,
  Veteran,
} from "../types";
import { FactorGroup } from "./FactorGroup";
import { PresetBar } from "./PresetBar";
import { PrioritySection } from "./PrioritySection";
import styles from "./FilterPanel.module.css";

type Props = {
  filter: FilterState;
  veterans: Veteran[];
  uqlDiagnostic: UqlDiagnostic | null;
  onChange: (next: FilterState) => void;
  onClearRoster: () => void;
};

const BLUE_CATALOG: FactorOption[] = [
  { name: ANY_FACTOR, type: 1 },
  ...BLUE_KINDS.map((name) => ({ name, type: 1 })),
];
const PINK_CATALOG: FactorOption[] = PINK_KINDS.map((row) => ({ name: row.kind, type: 2 }));

function JoinToggle({
  value,
  onChange,
  andLabel,
  orLabel,
}: {
  value: JoinMode;
  onChange: (join: JoinMode) => void;
  andLabel: string;
  orLabel: string;
}) {
  return (
    <div className={styles.join} role="group">
      <button
        type="button"
        className={value === "and" ? styles.joinOn : ""}
        aria-pressed={value === "and"}
        onClick={() => onChange("and")}
      >
        {andLabel}
      </button>
      <button
        type="button"
        className={value === "or" ? styles.joinOn : ""}
        aria-pressed={value === "or"}
        onClick={() => onChange("or")}
      >
        {orLabel}
      </button>
    </div>
  );
}

function Combination({
  index,
  total,
  group,
  greens,
  whites,
  maxStars,
  onGroup,
  onRemove,
}: {
  index: number;
  total: number;
  group: SparkGroup;
  greens: FactorOption[];
  whites: FactorOption[];
  maxStars: number;
  onGroup: (group: SparkGroup) => void;
  onRemove: () => void;
}) {
  return (
    <div className={styles.combo}>
      <header className={styles.comboHead}>
        <strong>Combination {index + 1}</strong>
        <JoinToggle
          value={group.join}
          onChange={(join) => onGroup({ ...group, join })}
          andLabel="All (AND)"
          orLabel="Any (OR)"
        />
        {total > 1 ? (
          <button type="button" className={styles.clearMini} onClick={onRemove}>
            Remove
          </button>
        ) : null}
      </header>
      <FactorGroup
        title="Blue Factors (Stats)"
        addLabel="Add Blue Factor"
        placeholder="Find blue factors (or Any)"
        types={[1]}
        catalog={BLUE_CATALOG}
        sparks={group.sparks}
        onSparks={(sparks) => onGroup({ ...group, sparks })}
        maxStars={maxStars}
      />
      <FactorGroup
        title="Pink Factors (Aptitude)"
        addLabel="Add Pink Factor"
        placeholder="Find pink factors"
        types={[2]}
        catalog={PINK_CATALOG}
        sparks={group.sparks}
        onSparks={(sparks) => onGroup({ ...group, sparks })}
        maxStars={maxStars}
      />
      <FactorGroup
        title="Green Factors (Unique)"
        addLabel="Add Green Factor"
        placeholder="Find green factors"
        types={[3]}
        catalog={greens}
        sparks={group.sparks}
        onSparks={(sparks) => onGroup({ ...group, sparks })}
        maxStars={maxStars}
      />
      <FactorGroup
        title="White Factors (Skills / Races)"
        addLabel="Add White Factor"
        placeholder="Find white factors"
        types={[4, 5, 6]}
        catalog={whites}
        sparks={group.sparks}
        onSparks={(sparks) => onGroup({ ...group, sparks })}
        maxStars={maxStars}
      />
    </div>
  );
}

function FactorColumn({
  title,
  hint,
  node,
  onNode,
  greens,
  whites,
  maxStars,
}: {
  title: string;
  hint: string;
  node: NodeFilter;
  onNode: (node: NodeFilter) => void;
  greens: FactorOption[];
  whites: FactorOption[];
  maxStars: number;
}) {
  const summary = describeNode(node);

  return (
    <section className={styles.column}>
      <header className={styles.columnHead}>
        <h3>{title}</h3>
        <p>{hint}</p>
        <JoinToggle
          value={node.join}
          onChange={(join) => onNode({ ...node, join })}
          andLabel="Every combo (AND)"
          orLabel="Any combo (OR)"
        />
        {summary ? <p className={styles.summary}>{summary}</p> : null}
      </header>
      {node.groups.map((group, index) => (
        <Combination
          key={group.id}
          index={index}
          total={node.groups.length}
          group={group}
          greens={greens}
          whites={whites}
          maxStars={maxStars}
          onGroup={(next) => onNode(updateGroup(node, group.id, next))}
          onRemove={() => onNode(removeGroup(node, group.id))}
        />
      ))}
      <button type="button" className={styles.addCombo} onClick={() => onNode(addGroup(node))}>
        + Add combination
      </button>
    </section>
  );
}

const EXAMPLE_TAISHIN_UQL = `target = Narita Taishin
and Power >= 5
and (Power + Stamina) >= 8
and (Medium >= 2 or End Closer >= 2 or Turf >= 2)
and affinity >= 40
and White count >= 12
and optional white in (Straightaway Spurt, Medium Corners ○, Medium Straightaways ○, End Closer Corners ○, End Closer Straightaways ○, priority = 0)
and lineage white in (Uma Stan, Slipstream, Nimble Navigator, Tail Held High, Playtime's Over!, priority = 1)
sort by score`;

export function FilterPanel({ filter, veterans, uqlDiagnostic, onChange, onClearRoster }: Props) {
  const greens = useMemo(() => uniqueFactorsByTypes([3]), []);
  const whites = useMemo(() => uniqueFactorsByTypes([4, 5, 6]), []);
  const characters = useMemo(() => allCharacters(), []);
  const scenarios = useMemo(() => allScenarios(), []);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [convertNotice, setConvertNotice] = useState<string | null>(null);

  const mode: QueryMode = filter.mode ?? "visual";
  const affinity = filter.affinity ?? emptyAffinity();
  const extras = filter.extras ?? emptyExtras();
  const priorities = filter.priorities ?? [];

  function setNode(key: "tree" | "main" | "gp1" | "gp2", node: NodeFilter) {
    onChange({ ...filter, [key]: node });
  }

  function setAffinity(patch: Partial<typeof affinity>) {
    onChange({ ...filter, affinity: { ...affinity, ...patch } });
  }

  function setExtras(patch: Partial<typeof extras>) {
    onChange({ ...filter, extras: { ...extras, ...patch } });
  }

  function switchMode(nextMode: QueryMode) {
    setConvertNotice(null);
    if (nextMode === "uql" && !(filter.uql ?? "").trim()) {
      const generated = filterToUql(filter, characterName);
      onChange({ ...filter, mode: "uql", uql: generated });
    } else {
      onChange({ ...filter, mode: nextMode });
    }
  }

  function syncFromVisual() {
    setConvertNotice(null);
    onChange({
      ...filter,
      mode: "uql",
      uql: filterToUql(filter, characterName),
    });
  }

  function convertToVisual() {
    const res = uqlToFilter(filter.uql ?? "", filter);
    if (!res.ok) {
      setConvertNotice(res.error ?? "Fix UQL syntax errors before converting.");
      return;
    }
    if (res.skipped.length > 0) {
      setConvertNotice(
        `Converted to Visual Builder. Skipped UQL-only clause(s): ${res.skipped.join("; ")}`,
      );
    } else {
      setConvertNotice("Converted all UQL clauses to Visual Builder.");
    }
    onChange(res.filter);
  }

  return (
    <section className={styles.panel}>
      <div className={styles.top}>
        <div>
          <div className={styles.titleBar}>
            <h2>Property Filters</h2>
            <div className={styles.modeTabs} role="tablist" aria-label="Filter mode">
              <button
                type="button"
                role="tab"
                aria-selected={mode === "visual"}
                className={mode === "visual" ? styles.modeOn : ""}
                onClick={() => switchMode("visual")}
              >
                Visual Builder
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={mode === "uql"}
                className={mode === "uql" ? styles.modeOn : ""}
                onClick={() => switchMode("uql")}
              >
                UQL Query
              </button>
            </div>
          </div>
          <p className={styles.lead}>
            {mode === "uql"
              ? "Write or paste uma.moe-compatible UQL queries with priority skills, arithmetic spark sums, and affinity filters."
              : "Filter by spark stars, priority skills, Target Uma affinity, G1 wins, and grandparent slots."}
          </p>
        </div>
        <div className={styles.actions}>
          {mode === "visual" ? (
            <button type="button" className={styles.clearMini} onClick={syncFromVisual}>
              Convert to UQL
            </button>
          ) : (
            <button type="button" className={styles.clearMini} onClick={convertToVisual}>
              Convert to Visual
            </button>
          )}
          <button
            type="button"
            className={styles.clearMini}
            onClick={() => {
              setConvertNotice(null);
              onChange(emptyFilter());
            }}
          >
            Reset
          </button>
          <details className={styles.rosterMenu}>
            <summary>Roster</summary>
            <button type="button" className={styles.danger} onClick={onClearRoster}>
              Clear loaded dump
            </button>
          </details>
        </div>
      </div>

      <div className={styles.targetBar}>
        <label className={styles.field}>
          Target Uma (for affinity)
          <select
            value={affinity.targetCharaId ?? ""}
            onChange={(e) =>
              setAffinity({ targetCharaId: e.target.value ? Number(e.target.value) : null })
            }
          >
            <option value="">None (no target affinity)</option>
            {characters.map((c) => (
              <option key={c.charaId} value={c.charaId}>
                {c.name}
              </option>
            ))}
          </select>
        </label>

        <label className={styles.field}>
          Partner / 2nd Parent (optional)
          <select
            value={
              affinity.partnerVeteranId
                ? `v:${affinity.partnerVeteranId}`
                : affinity.partnerCharaId
                  ? `c:${affinity.partnerCharaId}`
                  : ""
            }
            onChange={(e) => {
              const val = e.target.value;
              if (!val) {
                setAffinity({ partnerVeteranId: null, partnerCharaId: null });
              } else if (val.startsWith("v:")) {
                const vid = Number(val.slice(2));
                const vet = veterans.find((v) => v.id === vid);
                setAffinity({
                  partnerVeteranId: vid,
                  partnerCharaId: vet?.charaId ?? null,
                });
              } else if (val.startsWith("c:")) {
                setAffinity({
                  partnerVeteranId: null,
                  partnerCharaId: Number(val.slice(2)),
                });
              }
            }}
          >
            <option value="">None (single parent score)</option>
            <optgroup label="Owned veterans from loaded dump">
              {veterans.slice(0, 120).map((v) => (
                <option key={v.id} value={`v:${v.id}`}>
                  {v.name} ({v.rankScore.toLocaleString()}) · #{v.id}
                </option>
              ))}
            </optgroup>
            <optgroup label="Any character (approximate)">
              {characters.map((c) => (
                <option key={c.charaId} value={`c:${c.charaId}`}>
                  {c.name}
                </option>
              ))}
            </optgroup>
          </select>
        </label>

        <label className={styles.numField}>
          Min affinity
          <input
            type="number"
            min={0}
            max={400}
            value={affinity.minAffinity || ""}
            placeholder="0"
            onChange={(e) =>
              setAffinity({ minAffinity: Math.max(0, Number(e.target.value) || 0) })
            }
          />
        </label>

        <label className={styles.checkField}>
          <input
            type="checkbox"
            checked={affinity.excludeSameCharacter}
            onChange={(e) => setAffinity({ excludeSameCharacter: e.target.checked })}
          />
          Exclude same Uma as target/partner
        </label>
      </div>

      <PresetBar filter={filter} onLoad={onChange} />

      {convertNotice ? (
        <p className={styles.convertNotice}>
          <span>{convertNotice}</span>
          <button type="button" className={styles.noticeClose} onClick={() => setConvertNotice(null)}>
            ×
          </button>
        </p>
      ) : null}

      {mode === "uql" ? (
        <div className={styles.uqlBox}>
          <div className={styles.uqlHead}>
            <span
              className={`${styles.uqlStatus} ${
                uqlDiagnostic?.state === "invalid"
                  ? styles.uqlErr
                  : uqlDiagnostic?.state === "valid"
                    ? styles.uqlOk
                    : ""
              }`}
            >
              {uqlDiagnostic?.message ?? "Ready"}
            </span>
            <div className={styles.uqlBtns}>
              <button
                type="button"
                className={styles.clearMini}
                onClick={convertToVisual}
              >
                Convert to visual
              </button>
              <button
                type="button"
                className={styles.clearMini}
                onClick={syncFromVisual}
              >
                Sync from visual
              </button>
              <button
                type="button"
                className={styles.clearMini}
                onClick={() =>
                  onChange({ ...filter, uql: EXAMPLE_TAISHIN_UQL, sort: "priorityScore" })
                }
              >
                Load Taishin example
              </button>
            </div>
          </div>

          <textarea
            className={styles.uqlInput}
            rows={7}
            spellCheck={false}
            placeholder="target = Narita Taishin and Power >= 5 and (Power + Stamina) >= 8 and optional white in (Straightaway Spurt, Medium Corners ○, priority = 0)"
            value={filter.uql ?? ""}
            onChange={(e) => onChange({ ...filter, uql: e.target.value })}
          />

          {uqlDiagnostic?.warnings.length ? (
            <p className={styles.uqlWarn}>{uqlDiagnostic.warnings.join(" ")}</p>
          ) : null}

          <details className={styles.uqlHelp}>
            <summary>Supported UQL syntax &amp; fields</summary>
            <p>
              <code>target = Name</code>, <code>partner = Name</code>, <code>affinity &gt;= 40</code>,{" "}
              <code>Power &gt;= 5</code>, <code>(Power + Stamina) &gt;= 8</code>,{" "}
              <code>Medium &gt;= 2 or End Closer &gt;= 2</code>, <code>Main(Medium) &gt;= 2</code>,{" "}
              <code>GP1(Power) &gt;= 3</code>, <code>occurrences(Medium) &gt;= 2</code>,{" "}
              <code>White count &gt;= 12</code>, <code>White stars &gt;= 20</code>,{" "}
              <code>Blue stars &gt;= 9</code>, <code>G1 wins &gt;= 12</code>,{" "}
              <code>Rank &gt;= 18000</code>, <code>Main not in (Gold Ship)</code>,{" "}
              <code>Scenario = Unity Cup</code>, <code>Race wins has (Arima Kinen)</code>,{" "}
              <code>optional white in (Skill A, Skill B, priority = 0)</code>,{" "}
              <code>lineage white in (Skill C, priority = 1)</code>, <code>sort by score / affinity / whites / g1 / rank</code>.
            </p>
          </details>
        </div>
      ) : (
        <>
          <div className={styles.columns}>
            <FactorColumn
              title="All"
              hint="Combined stars on the parent and both grandparents (up to 9★)"
              node={filter.tree}
              onNode={(node) => setNode("tree", node)}
              greens={greens}
              whites={whites}
              maxStars={9}
            />
            <FactorColumn
              title="Main Parent"
              hint="Stars on the main parent only (up to 3★)"
              node={filter.main}
              onNode={(node) => setNode("main", node)}
              greens={greens}
              whites={whites}
              maxStars={3}
            />
          </div>

          <PrioritySection
            rules={priorities}
            whites={whites}
            sort={filter.sort}
            onChange={(next) => onChange({ ...filter, priorities: next })}
            onSortScore={() => onChange({ ...filter, sort: "priorityScore" })}
          />

          <div className={styles.advWrap}>
            <button
              type="button"
              className={styles.advToggle}
              onClick={() => setShowAdvanced((v) => !v)}
            >
              {showAdvanced ? "▾ Hide GP1 / GP2 & stat/win filters" : "▸ Show GP1 / GP2, star totals, G1 wins & scenario filters"}
            </button>

            {showAdvanced ? (
              <div className={styles.advBody}>
                <div className={styles.extraGrid}>
                  <label className={styles.numField}>
                    Min Blue ★
                    <input
                      type="number"
                      min={0}
                      max={9}
                      value={extras.minBlueStars || ""}
                      placeholder="0"
                      onChange={(e) => setExtras({ minBlueStars: Math.max(0, Number(e.target.value) || 0) })}
                    />
                  </label>
                  <label className={styles.numField}>
                    Min Pink ★
                    <input
                      type="number"
                      min={0}
                      max={9}
                      value={extras.minPinkStars || ""}
                      placeholder="0"
                      onChange={(e) => setExtras({ minPinkStars: Math.max(0, Number(e.target.value) || 0) })}
                    />
                  </label>
                  <label className={styles.numField}>
                    Min White Count
                    <input
                      type="number"
                      min={0}
                      max={50}
                      value={extras.minWhiteCount || ""}
                      placeholder="0"
                      onChange={(e) => setExtras({ minWhiteCount: Math.max(0, Number(e.target.value) || 0) })}
                    />
                  </label>
                  <label className={styles.numField}>
                    Min White ★
                    <input
                      type="number"
                      min={0}
                      max={99}
                      value={extras.minWhiteStars || ""}
                      placeholder="0"
                      onChange={(e) => setExtras({ minWhiteStars: Math.max(0, Number(e.target.value) || 0) })}
                    />
                  </label>
                  <label className={styles.numField}>
                    Min G1 Wins
                    <input
                      type="number"
                      min={0}
                      max={40}
                      value={extras.minG1Wins || ""}
                      placeholder="0"
                      onChange={(e) => setExtras({ minG1Wins: Math.max(0, Number(e.target.value) || 0) })}
                    />
                  </label>
                  <label className={styles.numField}>
                    Min Rank Score
                    <input
                      type="number"
                      min={0}
                      step={500}
                      value={extras.minRankScore || ""}
                      placeholder="0"
                      onChange={(e) => setExtras({ minRankScore: Math.max(0, Number(e.target.value) || 0) })}
                    />
                  </label>
                  <label className={styles.field}>
                    Scenario
                    <select
                      value={extras.scenarioIds[0] ?? ""}
                      onChange={(e) =>
                        setExtras({ scenarioIds: e.target.value ? [Number(e.target.value)] : [] })
                      }
                    >
                      <option value="">Any scenario</option>
                      {scenarios.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className={styles.field}>
                    Include Main Character
                    <select
                      value={extras.includeMainCharaIds[0] ?? ""}
                      onChange={(e) =>
                        setExtras({
                          includeMainCharaIds: e.target.value ? [Number(e.target.value)] : [],
                        })
                      }
                    >
                      <option value="">Any character</option>
                      {characters.map((c) => (
                        <option key={c.charaId} value={c.charaId}>
                          {c.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className={styles.field}>
                    Exclude Main Character
                    <select
                      value={extras.excludeMainCharaIds[0] ?? ""}
                      onChange={(e) =>
                        setExtras({
                          excludeMainCharaIds: e.target.value ? [Number(e.target.value)] : [],
                        })
                      }
                    >
                      <option value="">None excluded</option>
                      {characters.map((c) => (
                        <option key={c.charaId} value={c.charaId}>
                          {c.name}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>

                <div className={styles.columns}>
                  <FactorColumn
                    title="Grandparent 1 (GP 1)"
                    hint="Sparks on Grandparent 1 only (up to 3★)"
                    node={filter.gp1 ?? emptyNode()}
                    onNode={(node) => setNode("gp1", node)}
                    greens={greens}
                    whites={whites}
                    maxStars={3}
                  />
                  <FactorColumn
                    title="Grandparent 2 (GP 2)"
                    hint="Sparks on Grandparent 2 only (up to 3★)"
                    node={filter.gp2 ?? emptyNode()}
                    onNode={(node) => setNode("gp2", node)}
                    greens={greens}
                    whites={whites}
                    maxStars={3}
                  />
                </div>
              </div>
            ) : null}
          </div>
        </>
      )}
    </section>
  );
}
