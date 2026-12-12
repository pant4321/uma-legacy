import type { Veteran } from "../types";
import { compactVeteransForSim } from "./ttSim";

type Mode = "cm" | "tt";
const prefix = "uma-legacy:optimizer:v1:";
const owners = new Map<Mode, RunSession>();

// Include every simulator input, including skills and aptitudes on middle rows.
export function fingerprint(input: unknown): string {
  const raw = JSON.stringify(input);
  let a = 2166136261, b = 5381;
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    a = Math.imul(a ^ code, 16777619);
    b = Math.imul(b, 33) ^ code;
  }
  return [raw.length, a, b].join("-");
}

export const rosterFingerprint = (veterans: Veteran[]) => fingerprint(compactVeteransForSim(veterans));

type SavedRun<C, R> = { roster: string; config: C; result?: R; batches?: Record<string, string> };

export function readRun<C, R>(mode: Mode, roster: string): SavedRun<C, R> | null {
  try {
    const data = JSON.parse(sessionStorage.getItem(prefix + mode) ?? "null");
    if (data?.roster === roster && data.config && typeof data.config === "object") return data;
  } catch { /* Storage can be disabled. */ }
  return null;
}

export function forgetRun(mode: Mode) {
  owners.delete(mode);
  try { sessionStorage.removeItem(prefix + mode); } catch { /* Best effort. */ }
}

// One bounded snapshot per optimizer per browser tab. A superseded worker
// must never write into a newer run, even when its result arrives late.
export class RunSession {
  private readonly data: SavedRun<unknown, unknown>;
  constructor(private mode: Mode, roster: string, config: unknown, resume = false) {
    const previous = resume ? readRun(mode, roster) : null;
    const batches = previous && fingerprint(previous.config) === fingerprint(config)
      ? previous.batches : undefined;
    this.data = { roster, config, batches: batches ?? {} };
    owners.set(mode, this);
    this.save();
  }

  private save() {
    if (owners.get(this.mode) !== this) return;
    try { sessionStorage.setItem(prefix + this.mode, JSON.stringify(this.data)); }
    catch { forgetRun(this.mode); }
  }

  remember<T>(key: string, value: T): T {
    const batches = this.data.batches;
    if (!batches || owners.get(this.mode) !== this) return value;
    if (Object.hasOwn(batches, key)) return JSON.parse(batches[key]);
    batches[key] = JSON.stringify(value);
    this.save();
    return value;
  }

  async batch(key: string, compute: () => Promise<string>): Promise<string> {
    const cached = this.data.batches?.[key];
    if (cached !== undefined) return JSON.parse(cached);
    return this.remember(key, await compute());
  }

  finish(result: unknown) {
    delete this.data.batches;
    this.data.result = result;
    this.save();
    if (owners.get(this.mode) === this) owners.delete(this.mode);
  }

  cancel() {
    if (owners.get(this.mode) === this) forgetRun(this.mode);
  }
}

export function runBatch(session: RunSession | undefined, key: string, compute: () => Promise<string>) {
  return session ? session.batch(key, compute) : compute();
}

// Keep previous completed runs separate from the single in-progress checkpoint.
type HistoryName = "tt-opt" | "tt-score" | "cm-opt" | "cm-lab";

export function clearRunHistories() {
  for (const name of ["tt-opt", "tt-score", "cm-opt", "cm-lab"]) {
    try { sessionStorage.removeItem(prefix + name); } catch { /* Storage disabled. */ }
  }
}

export class ResultHistory<T> {
  private entries = new Map<string, T>();

  constructor(private limit = 60, private name?: HistoryName) {
    if (!name) return;
    try {
      const saved = JSON.parse(sessionStorage.getItem(prefix + name) ?? "[]");
      this.entries = new Map(saved.slice(-limit));
    } catch { /* Keep using the in-memory cache. */ }
  }

  get(key: string): T | undefined {
    const hit = this.entries.get(key);
    if (hit !== undefined) {
      this.entries.delete(key);
      this.entries.set(key, hit);
    }
    return hit;
  }

  set(key: string, value: T) {
    this.entries.delete(key);
    this.entries.set(key, value);
    if (this.entries.size > this.limit) this.entries.delete(this.entries.keys().next().value!);
    if (!this.name) return;
    try {
      sessionStorage.setItem(prefix + this.name, JSON.stringify([...this.entries]));
    } catch { /* Preserve in-memory hits when storage is full. */ }
  }

  clear() {
    this.entries.clear();
    if (this.name) {
      try { sessionStorage.removeItem(prefix + this.name); } catch { /* Storage disabled. */ }
    }
  }

  get size() { return this.entries.size; }
}
