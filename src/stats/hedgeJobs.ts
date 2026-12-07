/**
 * Runs the hedge optimiser off the page's main thread, so that picking provinces never freezes the
 * page. Jobs run one at a time on a Web Worker (hedge.worker.ts); a job whose answer is no longer
 * wanted (its AbortSignal fired) is dropped, and if it is already running the worker is replaced.
 * Answers are kept by key, so going back to an earlier selection is instant. Without workers (tests,
 * very old browsers) the jobs run on the main thread instead.
 */
import { bestSoloHedge, bestTeamHedge, type HedgeResult, type WeightedPoint } from './hedge';

export interface HedgeJob {
  kind: 'solo' | 'team';
  points: WeightedPoint[];
  scaleKm: number;
}

/** Candidate starting spots: fewer than the build uses, as the points are already merged into blocks. */
const CANDIDATES = 160;

export function solveHedge(job: HedgeJob): HedgeResult {
  const options = { scaleKm: job.scaleKm, candidates: CANDIDATES };
  return job.kind === 'team' ? bestTeamHedge(job.points, options) : bestSoloHedge(job.points, options);
}

export const isAbort = (err: unknown): boolean => err instanceof DOMException && err.name === 'AbortError';
const abortError = () => new DOMException('The hedge is no longer needed', 'AbortError');

interface Pending {
  id: number;
  key: string | null;
  job: HedgeJob;
  resolve: (result: HedgeResult) => void;
  reject: (err: unknown) => void;
  signal?: AbortSignal;
  onAbort?: () => void;
}

const CACHE_SIZE = 96;

class HedgeRunner {
  private worker: Worker | null = null;
  private noWorker = false;
  private readonly queue: Pending[] = [];
  private current: Pending | null = null;
  private nextId = 1;
  private readonly cache = new Map<string, HedgeResult>();

  cached(key: string): HedgeResult | null {
    return this.cache.get(key) ?? null;
  }

  run(job: HedgeJob, options: { key?: string; signal?: AbortSignal } = {}): Promise<HedgeResult> {
    const key = options.key ?? null;
    const cached = key !== null ? this.cache.get(key) : undefined;
    if (cached) return Promise.resolve(cached);
    return new Promise((resolve, reject) => {
      const signal = options.signal;
      if (signal?.aborted) { reject(abortError()); return; }
      const item: Pending = { id: this.nextId++, key, job, resolve, reject, signal };
      if (signal) {
        item.onAbort = () => this.abort(item);
        signal.addEventListener('abort', item.onAbort, { once: true });
      }
      this.queue.push(item);
      this.pump();
    });
  }

  private abort(item: Pending) {
    const i = this.queue.indexOf(item);
    if (i >= 0) {
      this.queue.splice(i, 1);
      item.reject(abortError());
      return;
    }
    if (this.current === item) {
      // A worker cannot be interrupted, so the one doing unwanted work is replaced.
      this.worker?.terminate();
      this.worker = null;
      this.current = null;
      item.reject(abortError());
      this.pump();
    }
  }

  private pump() {
    if (this.current || this.queue.length === 0) return;
    const item = this.queue.shift()!;
    this.current = item;
    const worker = this.ensureWorker();
    if (worker) {
      worker.postMessage({ id: item.id, job: item.job });
      return;
    }
    // On the main thread: let the page paint first.
    setTimeout(() => {
      if (this.current !== item) return;
      try {
        this.finish(item, solveHedge(item.job));
      } catch (err) {
        this.fail(item, err);
      }
    }, 0);
  }

  private ensureWorker(): Worker | null {
    if (this.worker) return this.worker;
    if (this.noWorker || typeof Worker === 'undefined') return null;
    try {
      const worker = new Worker(new URL('./hedge.worker.ts', import.meta.url), { type: 'module' });
      worker.onmessage = (e: MessageEvent<{ id: number; result?: HedgeResult; error?: string }>) => {
        const item = this.current;
        if (!item || e.data.id !== item.id || worker !== this.worker) return;
        if (e.data.result) this.finish(item, e.data.result);
        else this.fail(item, new Error(e.data.error ?? 'The hedge could not be worked out.'));
      };
      worker.onerror = (e) => {
        // The worker would not start (blocked or missing): run on the main thread from now on.
        e.preventDefault();
        if (worker !== this.worker) return;
        worker.terminate();
        this.worker = null;
        this.noWorker = true;
        const item = this.current;
        this.current = null;
        if (item) this.queue.unshift(item);
        this.pump();
      };
      this.worker = worker;
      return worker;
    } catch {
      this.noWorker = true;
      return null;
    }
  }

  private settle(item: Pending) {
    if (item.signal && item.onAbort) item.signal.removeEventListener('abort', item.onAbort);
    this.current = null;
  }

  private finish(item: Pending, result: HedgeResult) {
    if (this.current !== item) return;
    this.settle(item);
    if (item.key !== null) {
      this.cache.set(item.key, result);
      if (this.cache.size > CACHE_SIZE) this.cache.delete(this.cache.keys().next().value!);
    }
    item.resolve(result);
    this.pump();
  }

  private fail(item: Pending, err: unknown) {
    if (this.current !== item) return;
    this.settle(item);
    item.reject(err);
    this.pump();
  }
}

const runner = new HedgeRunner();

/** The best solo pin or pair of pins for some weighted points, worked out in the background. */
export const runHedge = (job: HedgeJob, options: { key?: string; signal?: AbortSignal } = {}): Promise<HedgeResult> => runner.run(job, options);

/** A hedge worked out earlier under `key`, if it is still kept. */
export const cachedHedge = (key: string): HedgeResult | null => runner.cached(key);
