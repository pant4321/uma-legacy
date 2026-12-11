export class WorkerHandle {
  private worker: Worker;
  private nextId = 1;
  private pending = new Map<number, { resolve: (v: string) => void; reject: (e: Error) => void }>();
  private terminated = false;
  private onCrash?: () => void;

  constructor(onCrash?: () => void) {
    this.onCrash = onCrash;
    this.worker = new Worker(new URL("../workers/ttSim.worker.ts", import.meta.url), { type: "module" });
    this.worker.onmessage = (ev: MessageEvent) => {
      const { id, ok, result, error } = ev.data;
      const p = this.pending.get(id);
      if (!p) return;
      this.pending.delete(id);
      if (ok) p.resolve(result);
      else p.reject(new Error(error || "Race simulation error"));
    };
    const handleCrash = (message: string) => {
      if (this.terminated) return;
      this.rejectAll(message);
      this.onCrash?.();
    };
    this.worker.onerror = (ev) => {
      handleCrash(ev.message || "Worker crashed");
    };
    this.worker.onmessageerror = () => {
      handleCrash("Worker message deserialization failed");
    };
  }

  private rejectAll(message: string) {
    if (this.pending.size === 0) return;
    const err = new Error(message);
    for (const [, p] of this.pending) p.reject(err);
    this.pending.clear();
  }

  call(type: string, payload: unknown, transfer?: Transferable[]): Promise<string> {
    if (this.terminated) {
      return Promise.reject(new Error("Worker terminated"));
    }
    return new Promise((resolve, reject) => {
      const id = this.nextId++;
      this.pending.set(id, { resolve, reject });
      this.worker.postMessage({ id, type, payload }, transfer ?? []);
    });
  }

  terminate(reason = "Worker terminated") {
    if (this.terminated) return;
    this.terminated = true;
    this.rejectAll(reason);
    this.worker.terminate();
  }
}

export type WorkerEnvInfo = {
  hardwareConcurrency?: number;
  userAgent?: string;
  maxTouchPoints?: number;
  deviceMemory?: number;
};

export function computeWorkerCount(env?: WorkerEnvInfo): number {
  const nav =
    typeof navigator !== "undefined"
      ? (navigator as Navigator & { deviceMemory?: number })
      : undefined;
  const hw = env?.hardwareConcurrency ?? nav?.hardwareConcurrency ?? 4;
  const ua = env?.userAgent ?? nav?.userAgent ?? "";
  const maxTouchPoints = env?.maxTouchPoints ?? nav?.maxTouchPoints ?? 0;
  const deviceMemory = env?.deviceMemory ?? nav?.deviceMemory;

  const isMobileUa =
    /Mobi|Android|iPhone|iPod|iPad/i.test(ua) ||
    (/Macintosh/i.test(ua) && maxTouchPoints > 1);
  if (isMobileUa) {
    return Math.max(2, Math.min(hw, 2));
  }
  if (typeof deviceMemory === "number" && deviceMemory <= 2) {
    return Math.max(2, Math.min(hw, 2));
  }
  if (maxTouchPoints > 0 || (typeof deviceMemory === "number" && deviceMemory <= 4)) {
    return Math.max(2, Math.min(hw, 4));
  }
  return Math.max(2, Math.min(hw, 8));
}

let poolPromise: Promise<WorkerHandle[]> | null = null;
let poolGeneration = 0;

export function resetWasmWorkerPool(reason = "Worker pool reset"): void {
  poolGeneration++;
  const prev = poolPromise;
  poolPromise = null;
  if (prev) {
    void prev
      .then((workers) => {
        for (const w of workers) w.terminate(reason);
      })
      .catch(() => {
        // already handled during pool initialization
      });
  }
}

function assetUrl(relPath: string): string {
  const base = (import.meta as any).env?.BASE_URL ?? "/";
  return new URL(relPath.replace(/^\//, ""), new URL(base, window.location.href)).toString();
}

async function ensureGzipBytes(raw: Uint8Array): Promise<Uint8Array> {
  if (raw.length >= 2 && raw[0] === 0x1f && raw[1] === 0x8b) {
    return raw;
  }
  // Browsers transparently gunzip responses served with Content-Encoding: gzip (e.g. vite preview)
  if (typeof CompressionStream === "undefined") {
    throw new Error("Unable to decode race data in this browser");
  }
  const copy = new Uint8Array(raw.byteLength);
  copy.set(raw);
  const stream = new Blob([copy.buffer]).stream().pipeThrough(new CompressionStream("gzip"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

export async function getSimWorkerPool(onLoading?: () => void): Promise<WorkerHandle[]> {
  if (!poolPromise) {
    const generation = ++poolGeneration;
    let createdWorkers: WorkerHandle[] = [];
    const resetThisPool = () => {
      if (poolGeneration === generation) {
        poolPromise = null;
      }
      for (const w of createdWorkers) w.terminate("Worker crashed");
    };
    poolPromise = (async () => {
      onLoading?.();
      const wasmJsUrl = assetUrl("wasm/uma_tt_sim_wasm.js");
      const wasmBgUrl = assetUrl("wasm/uma_tt_sim_wasm_bg.wasm");
      const dataUrl = assetUrl("wasm/tt_sim_data.bin.gz");

      const resp = await fetch(dataUrl);
      if (!resp.ok) throw new Error(`Failed to fetch race data (${resp.status})`);
      const dataBytes = await ensureGzipBytes(new Uint8Array(await resp.arrayBuffer()));

      const count = computeWorkerCount();
      createdWorkers = Array.from({ length: count }, () => new WorkerHandle(resetThisPool));

      // Stagger worker initialization in pairs to avoid a cold-start WASM memory/CPU spike
      for (let i = 0; i < createdWorkers.length; i += 2) {
        await Promise.all(
          createdWorkers.slice(i, i + 2).map((w) => {
            const copy = dataBytes.slice();
            return w.call("init", { wasmJsUrl, wasmBgUrl, dataBuffer: copy.buffer }, [copy.buffer]);
          }),
        );
      }
      return createdWorkers;
    })().catch((err) => {
      for (const w of createdWorkers) w.terminate("Worker pool initialization failed");
      if (poolGeneration === generation) {
        poolPromise = null;
      }
      throw err;
    });
  }
  return poolPromise;
}
