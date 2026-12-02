import type { Spark, SparkFocus, SparkType, Veteran } from "../types";
import { FOCUS_SLOTS, TREE_SLOTS } from "../types";

export type SparkChip = {
  name: string;
  type: SparkType;
  totalStars: number;
  parentStars: number;
  inheritPct: number;
};

export type SparkChipGroup = {
  id: "blue" | "pink" | "green" | "white" | "race" | "scenario";
  label: string;
  chips: SparkChip[];
};

const BASE_RATE: Record<"blue" | "pink" | "green" | "white" | "race", [number, number, number]> = {
  blue: [70, 80, 90],
  pink: [1, 3, 5],
  green: [5, 10, 15],
  white: [3, 6, 9],
  race: [1, 2, 3],
};

function rateKey(type: SparkType): keyof typeof BASE_RATE | null {
  if (type === 1) return "blue";
  if (type === 2) return "pink";
  if (type === 3) return "green";
  if (type === 5) return "race";
  if (type === 4 || type === 6) return "white";
  return null;
}

function slotChance(type: SparkType, stars: number, affinity = 0): number {
  const key = rateKey(type);
  if (!key || stars < 1) return 0;
  const base = BASE_RATE[key][Math.max(0, Math.min(2, stars - 1))] / 100;
  const mult = 1 + Math.max(0, affinity) / 100;
  return Math.min(1, base * mult);
}

export function inheritChance(
  type: SparkType,
  parentStars: number,
  gp1Stars: number,
  gp2Stars: number,
  affinity = 0,
): number {
  const fail =
    (1 - slotChance(type, parentStars, affinity)) *
    (1 - slotChance(type, gp1Stars, affinity)) *
    (1 - slotChance(type, gp2Stars, affinity));
  return (1 - fail * fail) * 100;
}

export function pairInheritChance(
  type: SparkType,
  p1Stars: number,
  p1Gp1Stars: number,
  p1Gp2Stars: number,
  p2Stars: number,
  p2Gp1Stars: number,
  p2Gp2Stars: number,
  affinity = 0,
): number {
  const fail =
    (1 - slotChance(type, p1Stars, affinity)) *
    (1 - slotChance(type, p1Gp1Stars, affinity)) *
    (1 - slotChance(type, p1Gp2Stars, affinity)) *
    (1 - slotChance(type, p2Stars, affinity)) *
    (1 - slotChance(type, p2Gp1Stars, affinity)) *
    (1 - slotChance(type, p2Gp2Stars, affinity));
  return (1 - fail * fail) * 100;
}

export function formatInheritPct(pct: number): string {
  if (pct >= 99.95) return "100%";
  if (pct >= 10) return `${pct.toFixed(1)}%`;
  return `${pct.toFixed(2)}%`;
}

type Acc = {
  name: string;
  type: SparkType;
  self: number;
  gp1: number;
  gp2: number;
};

function bump(acc: Acc, slot: Spark["slot"], stars: number) {
  if (slot === "self") acc.self = Math.max(acc.self, stars);
  if (slot === "parent1") acc.gp1 = Math.max(acc.gp1, stars);
  if (slot === "parent2") acc.gp2 = Math.max(acc.gp2, stars);
}

export function sparkChips(veteran: Veteran, focus: SparkFocus, affinity = 0): SparkChip[] {
  const acc = new Map<string, Acc>();
  for (const spark of veteran.sparks) {
    if (!TREE_SLOTS.includes(spark.slot)) continue;
    const key = `${spark.type}:${spark.name}`;
    let row = acc.get(key);
    if (!row) {
      row = { name: spark.name, type: spark.type, self: 0, gp1: 0, gp2: 0 };
      acc.set(key, row);
    }
    bump(row, spark.slot, spark.stars);
  }

  const slots = FOCUS_SLOTS[focus];
  const chips: SparkChip[] = [];
  for (const row of acc.values()) {
    let total = 0;
    if (slots.includes("self")) total += row.self;
    if (slots.includes("parent1")) total += row.gp1;
    if (slots.includes("parent2")) total += row.gp2;
    if (total <= 0) continue;
    chips.push({
      name: row.name,
      type: row.type,
      totalStars: total,
      parentStars: row.self,
      inheritPct: inheritChance(row.type, row.self, row.gp1, row.gp2, affinity),
    });
  }

  chips.sort((a, b) => a.type - b.type || b.totalStars - a.totalStars || a.name.localeCompare(b.name));
  return chips;
}

export function groupSparkChips(chips: SparkChip[]): SparkChipGroup[] {
  const buckets: Record<SparkChipGroup["id"], SparkChip[]> = {
    blue: [],
    pink: [],
    green: [],
    white: [],
    race: [],
    scenario: [],
  };
  for (const chip of chips) {
    if (chip.type === 1) buckets.blue.push(chip);
    else if (chip.type === 2) buckets.pink.push(chip);
    else if (chip.type === 3) buckets.green.push(chip);
    else if (chip.type === 5) buckets.race.push(chip);
    else if (chip.type === 6) buckets.scenario.push(chip);
    else buckets.white.push(chip);
  }
  const labels: { id: SparkChipGroup["id"]; label: string }[] = [
    { id: "blue", label: "Blue" },
    { id: "pink", label: "Pink" },
    { id: "green", label: "Green" },
    { id: "white", label: "Normal whites" },
    { id: "race", label: "Race whites" },
    { id: "scenario", label: "Scenario whites" },
  ];
  return labels
    .map((row) => ({ ...row, chips: buckets[row.id] }))
    .filter((row) => row.chips.length > 0);
}

/** Headers: SPARK TOTAL only on normal whites; race/scenario keep count; blue/pink/green are label-only. */
export function formatSparkGroupHeading(
  groupId: SparkChipGroup["id"],
  label: string,
  chips: { totalStars: number }[],
): string {
  if (groupId === "white") {
    const sparkTotal = chips.reduce((sum, chip) => sum + chip.totalStars, 0);
    return `${label} (${chips.length}) - SPARK TOTAL (${sparkTotal})`;
  }
  if (groupId === "race" || groupId === "scenario") {
    return `${label} (${chips.length})`;
  }
  return label;
}

import { ANY_FACTOR } from "./sparks";

export function matchedSparkKeys(filter: {
  tree: { groups: { sparks: { type: number; kind: string }[] }[] };
  main: { groups: { sparks: { type: number; kind: string }[] }[] };
  gp1?: { groups: { sparks: { type: number; kind: string }[] }[] };
  gp2?: { groups: { sparks: { type: number; kind: string }[] }[] };
  priorities?: { kind: string }[];
}): Set<string> {
  const keys = new Set<string>();
  for (const node of [filter.tree, filter.main, filter.gp1, filter.gp2]) {
    if (!node) continue;
    for (const group of node.groups) {
      for (const rule of group.sparks) {
        if (!rule.kind || rule.kind === ANY_FACTOR) continue;
        keys.add(`${rule.type}:${rule.kind}`);
      }
    }
  }
  for (const rule of filter.priorities ?? []) {
    if (!rule.kind) continue;
    keys.add(`4:${rule.kind}`);
    keys.add(`5:${rule.kind}`);
    keys.add(`6:${rule.kind}`);
  }
  return keys;
}
