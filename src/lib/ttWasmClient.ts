import type { TeamSimResponse } from "./ttSim";

export interface SimProgress {
  stage: 'loading' | 'round1' | 'round2' | 'verifying' | 'done';
  label: string;
  pct: number;
}

class WorkerHandle {
  private worker: Worker;
  private nextId = 1;
  private pending = new Map<number, { resolve: (v: string) => void; reject: (e: Error) => void }>();

  constructor() {
    this.worker = new Worker(new URL('../workers/ttSim.worker.ts', import.meta.url), { type: 'module' });
    this.worker.onmessage = (ev: MessageEvent) => {
      const { id, ok, result, error } = ev.data;
      const p = this.pending.get(id);
      if (!p) return;
      this.pending.delete(id);
      if (ok) p.resolve(result);
      else p.reject(new Error(error || 'WASM worker error'));
    };
    this.worker.onerror = (ev) => {
      for (const [, p] of this.pending) p.reject(new Error(ev.message || 'Worker crashed'));
      this.pending.clear();
    };
  }

  call(type: string, payload: unknown, transfer?: Transferable[]): Promise<string> {
    return new Promise((resolve, reject) => {
      const id = this.nextId++;
      this.pending.set(id, { resolve, reject });
      this.worker.postMessage({ id, type, payload }, transfer ?? []);
    });
  }

  terminate() {
    this.worker.terminate();
  }
}

let poolPromise: Promise<WorkerHandle[]> | null = null;

function assetUrl(relPath: string): string {
  const base = (import.meta as any).env?.BASE_URL ?? '/';
  return new URL(relPath.replace(/^\//, ''), new URL(base, window.location.href)).toString();
}

async function ensureGzipBytes(raw: Uint8Array): Promise<Uint8Array> {
  if (raw.length >= 2 && raw[0] === 0x1f && raw[1] === 0x8b) {
    return raw;
  }
  // Browsers transparently gunzip responses served with Content-Encoding: gzip (e.g. vite preview)
  if (typeof CompressionStream === 'undefined') {
    throw new Error('Simulator data was auto-decompressed by server and CompressionStream is unavailable');
  }
  const copy = new Uint8Array(raw.byteLength);
  copy.set(raw);
  const stream = new Blob([copy.buffer]).stream().pipeThrough(new CompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

async function getPool(onProgress?: (p: SimProgress) => void): Promise<WorkerHandle[]> {
  if (!poolPromise) {
    let createdWorkers: WorkerHandle[] = [];
    poolPromise = (async () => {
      onProgress?.({ stage: 'loading', label: 'Loading local race simulator (~3 MB, cached)...', pct: 5 });
      const wasmJsUrl = assetUrl('wasm/uma_tt_sim_wasm.js');
      const wasmBgUrl = assetUrl('wasm/uma_tt_sim_wasm_bg.wasm');
      const dataUrl = assetUrl('wasm/tt_sim_data.bin.gz');

      const resp = await fetch(dataUrl);
      if (!resp.ok) throw new Error(`Failed to fetch simulator data (${resp.status})`);
      const dataBytes = await ensureGzipBytes(new Uint8Array(await resp.arrayBuffer()));

      const hw = typeof navigator !== 'undefined' ? navigator.hardwareConcurrency || 4 : 4;
      const count = Math.max(2, Math.min(hw, 8));
      createdWorkers = Array.from({ length: count }, () => new WorkerHandle());

      await Promise.all(
        createdWorkers.map((w) => {
          const copy = dataBytes.slice();
          return w.call('init', { wasmJsUrl, wasmBgUrl, dataBuffer: copy.buffer }, [copy.buffer]);
        }),
      );
      return createdWorkers;
    })().catch((err) => {
      for (const w of createdWorkers) w.terminate();
      poolPromise = null;
      throw err;
    });
  }
  return poolPromise;
}

function shardJobs<T>(items: T[], numShards: number): T[][] {
  const shards: T[][] = Array.from({ length: Math.min(numShards, items.length) }, () => []);
  items.forEach((item, idx) => shards[idx % shards.length].push(item));
  return shards;
}

export async function runWasmOptimizeTeam(
  req: {
    veterans: any[];
    mode?: 'expected' | 'ceiling';
    supportBonusPct?: number;
    oppMargin?: number;
    allowDupStyle?: boolean;
    mood?: number;
    screenSeeds?: number;
    verifyMatches?: number;
    locks?: Array<{ track: string; veteranId: number; style?: string }>;
    excludeVeteranIds?: number[];
  },
  onProgress?: (p: SimProgress) => void,
): Promise<TeamSimResponse> {
  const workers = await getPool(onProgress);
  const fullReq = {
    mode: 'expected' as const,
    supportBonusPct: 0,
    oppMargin: 5000,
    allowDupStyle: true,
    mood: 4,
    screenSeeds: 20,
    verifyMatches: 50,
    locks: [],
    excludeVeteranIds: [],
    ...req,
  };
  const reqJson = JSON.stringify(fullReq);
  const vetsJson = JSON.stringify(fullReq.veterans);

  // Stage 1A: Balanced Pareto frontier
  onProgress?.({ stage: 'round1', label: 'Round 1: Screening all Pareto candidates...', pct: 12 });
  const r1Plan = JSON.parse(await workers[0].call('plan_round1', { reqJson }));

  // Stage 1B: Round 1 (4 seeds) across all workers in parallel
  const r1Shards = shardJobs(r1Plan.jobs, workers.length * 2);
  let r1Done = 0;
  const r1Scores: any[] = [];
  let r1Cursor = 0;

  await Promise.all(
    workers.map(async (w) => {
      while (r1Cursor < r1Shards.length) {
        const shard = r1Shards[r1Cursor++];
        const out = JSON.parse(
          await w.call('sim_candidate_batch', {
            veteransJson: vetsJson,
            jobsJson: JSON.stringify(shard),
            estUmaRating: r1Plan.estUmaRating,
            mood: fullReq.mood,
            seeds: 4,
            seedBase: 40000,
          }),
        );
        r1Scores.push(...out);
        r1Done += shard.length;
        const pct = 12 + Math.round((r1Done / Math.max(1, r1Plan.jobs.length)) * 28);
        onProgress?.({ stage: 'round1', label: `Round 1: Screened ${r1Done}/${r1Plan.jobs.length} candidates`, pct });
      }
    }),
  );

  // Stage 1C: Select top 6 per (track, style) + locks
  const r2Jobs = JSON.parse(
    await workers[0].call('plan_round2', {
      veteransJson: vetsJson,
      r1ScoresJson: JSON.stringify(r1Scores),
      lockedKeysJson: JSON.stringify(r1Plan.lockedKeys),
    }),
  );

  // Stage 1D: Round 2 (20 seeds) across all workers in parallel
  const r2Shards = shardJobs(r2Jobs, workers.length * 2);
  let r2Done = 0;
  const r2Scores: any[] = [];
  let r2Cursor = 0;

  await Promise.all(
    workers.map(async (w) => {
      while (r2Cursor < r2Shards.length) {
        const shard = r2Shards[r2Cursor++];
        const out = JSON.parse(
          await w.call('sim_candidate_batch', {
            veteransJson: vetsJson,
            jobsJson: JSON.stringify(shard),
            estUmaRating: r1Plan.estUmaRating,
            mood: fullReq.mood,
            seeds: fullReq.screenSeeds,
            seedBase: 50000,
          }),
        );
        r2Scores.push(...out);
        r2Done += shard.length;
        const pct = 40 + Math.round((r2Done / Math.max(1, r2Jobs.length)) * 35);
        onProgress?.({ stage: 'round2', label: `Round 2: Deep-simmed ${r2Done}/${r2Jobs.length} finalists`, pct });
      }
    }),
  );

  // Stage 1E: Pick top 3 15-Uma finalist lineups
  onProgress?.({ stage: 'verifying', label: 'Verifying top 3 full 15-Uma lineups (50 matches each)...', pct: 78 });
  const finalists = JSON.parse(
    await workers[0].call('pick_finalists', { reqJson, r2ScoresJson: JSON.stringify(r2Scores) }),
  );

  // Stage 2: Verify all 3 finalists in parallel (with automatic post-verification [ACE] swap)
  let verifiedCount = 0;
  const verified = await Promise.all(
    finalists.map(async (f: any, idx: number) => {
      const w = workers[idx % workers.length];
      const scoreReq = {
        veterans: fullReq.veterans,
        slots: f.slots,
        matches: fullReq.verifyMatches,
        supportBonusPct: fullReq.supportBonusPct,
        oppMargin: fullReq.oppMargin,
        mood: fullReq.mood,
      };
      const res = JSON.parse(await w.call('verify_finalist', { reqJson: JSON.stringify(scoreReq) }));
      verifiedCount++;
      onProgress?.({
        stage: 'verifying',
        label: `Verified ${verifiedCount}/${finalists.length} finalist teams`,
        pct: 78 + Math.round((verifiedCount / Math.max(1, finalists.length)) * 20),
      });
      return res;
    }),
  );

  verified.sort((a, b) =>
    fullReq.mode === 'ceiling'
      ? (b.p90Score ?? 0) - (a.p90Score ?? 0)
      : (b.meanScore ?? 0) - (a.meanScore ?? 0),
  );
  onProgress?.({ stage: 'done', label: 'Optimization complete', pct: 100 });
  return verified[0];
}

export async function runWasmScoreTeam(req: {
  veterans: any[];
  slots: Record<string, Array<{ veteranId: number; style: string; isAce: boolean }>>;
  matches?: number;
  supportBonusPct?: number;
  oppMargin?: number;
  mood?: number;
}): Promise<TeamSimResponse> {
  const workers = await getPool();
  const fullReq = {
    matches: 50,
    supportBonusPct: 0,
    oppMargin: 5000,
    mood: 4,
    ...req,
  };
  return JSON.parse(await workers[0].call('score_team', { reqJson: JSON.stringify(fullReq) }));
}
