/** Web Worker: runs hedge jobs for hedgeJobs.ts, one message at a time. */
import { solveHedge, type HedgeJob } from './hedgeJobs';

const scope = self as unknown as { onmessage: ((e: MessageEvent<{ id: number; job: HedgeJob }>) => void) | null; postMessage: (message: unknown) => void };

scope.onmessage = (e) => {
  const { id, job } = e.data;
  try {
    scope.postMessage({ id, result: solveHedge(job) });
  } catch (err) {
    scope.postMessage({ id, error: err instanceof Error ? err.message : String(err) });
  }
};
