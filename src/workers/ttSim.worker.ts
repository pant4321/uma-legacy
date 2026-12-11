/// <reference lib="webworker" />

type WasmModule = {
  default: (
    input?:
      | { module_or_path: RequestInfo | URL | Response | BufferSource | WebAssembly.Module }
      | RequestInfo
      | URL
      | Response
      | BufferSource
      | WebAssembly.Module,
  ) => Promise<unknown>;
  init_sim_data: (packedGz: Uint8Array) => string;
  plan_round1: (reqJson: string) => string;
  sim_candidate_batch: (
    veteransJson: string,
    jobsJson: string,
    estUmaRating: number,
    mood: number,
    seeds: number,
    seedBase: number,
  ) => string;
  plan_round2: (veteransJson: string, r1ScoresJson: string, lockedKeysJson: string) => string;
  pick_finalists: (reqJson: string, r2ScoresJson: string) => string;
  verify_finalist: (reqJson: string) => string;
  score_team: (reqJson: string) => string;
  optimize_team: (reqJson: string) => string;
  cm_eval_comp_batch: (veteransJson: string, compsJson: string, presetJson: string, optsJson: string) => string;
  cm_screen_candidates: (veteransJson: string, presetJson: string, optsJson: string, lockedJson: string) => string;
};

let wasmMod: WasmModule | null = null;

async function ensureInit(wasmJsUrl: string, wasmBgUrl: string, dataBytes: Uint8Array): Promise<string> {
  if (!wasmMod) {
    // Dynamic ESM import from public/wasm/ works on GitHub Pages subpaths & Vite dev without bundler friction
    const mod = (await import(/* @vite-ignore */ wasmJsUrl)) as WasmModule;
    await mod.default({ module_or_path: wasmBgUrl });
    wasmMod = mod;
  }
  return wasmMod.init_sim_data(dataBytes);
}

self.onmessage = async (ev: MessageEvent) => {
  const { id, type, payload } = ev.data as { id: number; type: string; payload: any };
  try {
    let result: string;
    if (type === 'init') {
      result = await ensureInit(payload.wasmJsUrl, payload.wasmBgUrl, new Uint8Array(payload.dataBuffer));
    } else {
      if (!wasmMod) throw new Error('Worker not initialized');
      switch (type) {
        case 'plan_round1':
          result = wasmMod.plan_round1(payload.reqJson);
          break;
        case 'sim_candidate_batch':
          result = wasmMod.sim_candidate_batch(
            payload.veteransJson,
            payload.jobsJson,
            payload.estUmaRating,
            payload.mood,
            payload.seeds,
            payload.seedBase,
          );
          break;
        case 'plan_round2':
          result = wasmMod.plan_round2(payload.veteransJson, payload.r1ScoresJson, payload.lockedKeysJson);
          break;
        case 'pick_finalists':
          result = wasmMod.pick_finalists(payload.reqJson, payload.r2ScoresJson);
          break;
        case 'verify_finalist':
          result = wasmMod.verify_finalist(payload.reqJson);
          break;
        case 'score_team':
          result = wasmMod.score_team(payload.reqJson);
          break;
        case 'optimize_team':
          result = wasmMod.optimize_team(payload.reqJson);
          break;
        case 'cm_eval_comp_batch':
          result = wasmMod.cm_eval_comp_batch(
            payload.veteransJson,
            payload.compsJson,
            payload.presetJson,
            payload.optsJson,
          );
          break;
        case 'cm_screen_candidates':
          result = wasmMod.cm_screen_candidates(
            payload.veteransJson,
            payload.presetJson,
            payload.optsJson,
            payload.lockedJson,
          );
          break;
        default:
          throw new Error(`Unknown worker message type: ${type}`);
      }
    }
    self.postMessage({ id, ok: true, result });
  } catch (err: any) {
    self.postMessage({ id, ok: false, error: err?.message ?? String(err) });
  }
};
