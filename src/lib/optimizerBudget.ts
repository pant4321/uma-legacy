import { mobileDevice } from "./simWorkerPool";

// Keep the same candidates and constraints. Reduce repeated simulations first.

const budgets = {
  light: { cmScreen: 12, cmRounds: [30, 90, 300], ttFirst: 3, ttSecond: 8, ttTeams: 3 },
  balanced: { cmScreen: 24, cmRounds: [45, 160, 600], ttFirst: 4, ttSecond: 14, ttTeams: 4 },
  full: { cmScreen: 36, cmRounds: [60, 240, 1000], ttFirst: 4, ttSecond: 20, ttTeams: 6 },
} as const;

export function optimizerBudget(
  workers: number,
  sample?: { races: number; elapsedMs: number },
) {
  const mobile = mobileDevice();
  const initial = mobile || workers <= 2 ? budgets.light : workers <= 4 ? budgets.balanced : budgets.full;
  // Ignore tiny samples dominated by timer resolution or message overhead.
  if (!sample || sample.races < 40 || sample.elapsedMs < 100) return initial;
  const rate = sample.races * 1000 / sample.elapsedMs;
  // Target roughly 20 seconds for CM evaluation at the tier boundaries.
  if (rate < 400 || workers === 1) return budgets.light;
  if (rate < 750 || workers <= 2 || mobile) return budgets.balanced;
  return budgets.full;
}
