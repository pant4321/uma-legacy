/* tslint:disable */
/* eslint-disable */

/**
 * Evaluate a batch of 3-Uma Champions Meeting compositions using Common Random Numbers (CRN).
 */
export function cm_eval_comp_batch(veterans_json: string, comps_json: string, preset_json: string, opts_json: string): string;

/**
 * Stage 1 CM candidate screening: Pareto pre-filter + Ace/Support pool splitting.
 */
export function cm_screen_candidates(veterans_json: string, preset_json: string, opts_json: string, locked_json: string): string;

/**
 * Initialize the WASM simulator from the gzipped `tt_sim_data.bin.gz` bytes.
 */
export function init_sim_data(packed_gz: Uint8Array | number[]): string;

/**
 * Single-call full optimization (useful for single-worker fallback or Node testing).
 */
export function optimize_team(req_json: string): string;

/**
 * Stage 1E: Combinatorial 15-Uma search returning up to six diverse finalists.
 */
export function pick_finalists(req_json: string, r2_scores_json: string): string;

/**
 * Stage 1A: Balanced Pareto frontier per (track, style, chara_id).
 */
export function plan_round1(req_json: string): string;

/**
 * Stage 1C: Select top 6 per (track, style) + locks for Round 2.
 */
export function plan_round2(veterans_json: string, r1_scores_json: string, locked_keys_json: string): string;

/**
 * Score any custom 15-Uma lineup directly in the browser.
 */
export function score_team(req_json: string): string;

/**
 * Stage 1B / 1D: Simulate a worker's shard of candidate jobs for `seeds` races.
 */
export function sim_candidate_batch(veterans_json: string, jobs_json: string, est_uma_rating: number, mood: number, seeds: number, seed_base: number): string;

/**
 * Stage 2: Verify one finalist team (50 matches) with automatic post-verification [ACE] swap.
 */
export function verify_finalist(req_json: string): string;

export type InitInput = RequestInfo | URL | Response | BufferSource | WebAssembly.Module;

export interface InitOutput {
    readonly memory: WebAssembly.Memory;
    readonly cm_eval_comp_batch: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number) => [number, number, number, number];
    readonly cm_screen_candidates: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number) => [number, number, number, number];
    readonly init_sim_data: (a: number, b: number) => [number, number, number, number];
    readonly optimize_team: (a: number, b: number) => [number, number, number, number];
    readonly pick_finalists: (a: number, b: number, c: number, d: number) => [number, number, number, number];
    readonly plan_round1: (a: number, b: number) => [number, number, number, number];
    readonly plan_round2: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number, number, number];
    readonly score_team: (a: number, b: number) => [number, number, number, number];
    readonly sim_candidate_batch: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number) => [number, number, number, number];
    readonly verify_finalist: (a: number, b: number) => [number, number, number, number];
    readonly __wbindgen_externrefs: WebAssembly.Table;
    readonly __wbindgen_malloc: (a: number, b: number) => number;
    readonly __wbindgen_realloc: (a: number, b: number, c: number, d: number) => number;
    readonly __wbindgen_free: (a: number, b: number, c: number) => void;
    readonly __externref_table_dealloc: (a: number) => void;
    readonly __wbindgen_start: () => void;
}

export type SyncInitInput = BufferSource | WebAssembly.Module;

/**
 * Instantiates the given `module`, which can either be bytes or
 * a precompiled `WebAssembly.Module`.
 *
 * @param {{ module: SyncInitInput }} module - Passing `SyncInitInput` directly is deprecated.
 *
 * @returns {InitOutput}
 */
export function initSync(module: { module: SyncInitInput } | SyncInitInput): InitOutput;

/**
 * If `module_or_path` is {RequestInfo} or {URL}, makes a request and
 * for everything else, calls `WebAssembly.instantiate` directly.
 *
 * @param {{ module_or_path: InitInput | Promise<InitInput> }} module_or_path - Passing `InitInput` directly is deprecated.
 *
 * @returns {Promise<InitOutput>}
 */
export default function __wbg_init (module_or_path?: { module_or_path: InitInput | Promise<InitInput> } | InitInput | Promise<InitInput>): Promise<InitOutput>;
