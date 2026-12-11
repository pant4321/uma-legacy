import { useState } from "react";
import type { CmPresetTeam } from "../lib/cmTypes";
import type { Veteran } from "../types";
import {
  STYLE_LABELS,
  bestStyleForVeteran,
  type SlotConfig,
  type StyleNum,
} from "./cmUiUtils";
import styles from "./CmView.module.css";

interface Props {
  options: { eligible: Veteran[]; other: Veteran[] };
  value: number;
  onChange: (vetId: number) => void;
  ariaLabel: string;
  labelFormatter?: (v: Veteran) => string;
}

export function GroupedVeteranSelect({
  options,
  value,
  onChange,
  ariaLabel,
  labelFormatter = (v) => `[${v.rankScore.toLocaleString()}] ${v.name} (${v.title})`,
}: Props) {
  return (
    <select
      className={styles.selectInput}
      value={value}
      onChange={(e) => onChange(Number(e.target.value))}
      aria-label={ariaLabel}
    >
      {options.eligible.length > 0 ? (
        <optgroup label="Course-eligible">
          {options.eligible.map((v) => (
            <option key={v.id} value={v.id}>
              {labelFormatter(v)}
            </option>
          ))}
        </optgroup>
      ) : null}
      {options.other.length > 0 ? (
        <optgroup label="Other">
          {options.other.map((v) => (
            <option key={v.id} value={v.id}>
              {labelFormatter(v)}
            </option>
          ))}
        </optgroup>
      ) : null}
    </select>
  );
}

interface CustomPanelProps {
  useCustomOpponents: boolean;
  onToggleUseCustom: (checked: boolean) => void;
  customOpponents: CmPresetTeam[];
  sparringSlots: [SlotConfig, SlotConfig, SlotConfig] | null;
  onChangeSparringSlots: (next: [SlotConfig, SlotConfig, SlotConfig]) => void;
  vetById: Map<number, Veteran>;
  groupedAllVeterans: { eligible: Veteran[]; other: Veteran[] };
  customError: string | null;
  onAddRosterTeam: () => void;
  onImportJson: (raw: string) => boolean;
  onRemoveTeam: (idx: number) => void;
  onClearAll: () => void;
}

export function CmCustomOpponents({
  useCustomOpponents,
  onToggleUseCustom,
  customOpponents,
  sparringSlots,
  onChangeSparringSlots,
  vetById,
  groupedAllVeterans,
  customError,
  onAddRosterTeam,
  onImportJson,
  onRemoveTeam,
  onClearAll,
}: CustomPanelProps) {
  const [jsonInput, setJsonInput] = useState("");

  function handleImportClick() {
    if (onImportJson(jsonInput)) {
      setJsonInput("");
    }
  }

  return (
    <div className={styles.sectionBox}>
      <div className={styles.sectionHeader}>
        <span className={styles.sectionTitle}>Custom Opponents</span>
        <label className={styles.checkGroup}>
          <input
            type="checkbox"
            checked={useCustomOpponents}
            disabled={customOpponents.length === 0}
            onChange={(e) => onToggleUseCustom(e.target.checked)}
          />
          <span>Override preset lobby</span>
        </label>
      </div>

      {sparringSlots ? (
        <div className={styles.swapBody}>
          <span className={styles.smallLabel}>From roster:</span>
          {([0, 1, 2] as const).map((idx) => (
            <span key={idx} className={styles.controlGroup}>
              <GroupedVeteranSelect
                options={groupedAllVeterans}
                value={sparringSlots[idx].vetId}
                ariaLabel={`Sparring slot ${idx + 1}`}
                labelFormatter={(v) => `[${v.rankScore}] ${v.name} (${STYLE_LABELS[bestStyleForVeteran(v)]})`}
                onChange={(nextId) => {
                  const v = vetById.get(nextId);
                  const copy: [SlotConfig, SlotConfig, SlotConfig] = [
                    { ...sparringSlots[0] },
                    { ...sparringSlots[1] },
                    { ...sparringSlots[2] },
                  ];
                  copy[idx] = { vetId: nextId, style: v ? bestStyleForVeteran(v) : copy[idx].style };
                  onChangeSparringSlots(copy);
                }}
              />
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
                  onChangeSparringSlots(copy);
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
          <button type="button" className={styles.ghostBtn} onClick={onAddRosterTeam}>
            Add Roster Team
          </button>
        </div>
      ) : null}

      <textarea
        className={styles.customArea}
        value={jsonInput}
        onChange={(e) => setJsonInput(e.target.value)}
        placeholder="Paste team JSON..."
        aria-label="Custom opponent JSON"
      />
      <div className={styles.swapHeader}>
        <div className={styles.actionBtns} style={{ marginLeft: 0 }}>
          <button
            type="button"
            className={styles.ghostBtn}
            disabled={!jsonInput.trim()}
            onClick={handleImportClick}
          >
            Import JSON
          </button>
          {customOpponents.length > 0 ? (
            <button type="button" className={styles.ghostBtn} onClick={onClearAll}>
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
              <strong>{t.id}</strong> (avg{" "}
              {Math.round((t.members[0].score + t.members[1].score + t.members[2].score) / 3).toLocaleString()})
              <button
                type="button"
                className={styles.ghostBtn}
                onClick={() => onRemoveTeam(idx)}
                aria-label={`Remove ${t.id}`}
              >
                x
              </button>
            </span>
          ))}
        </div>
      ) : null}
    </div>
  );
}
