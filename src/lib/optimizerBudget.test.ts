import { describe, expect, it } from "vitest";
import { optimizerBudget } from "./optimizerBudget";
import { computeWorkerCount } from "./simWorkerPool";

describe("optimizer workload", () => {
  it("uses one worker on memory-constrained or single-core devices", () => {
    expect(computeWorkerCount({ hardwareConcurrency: 1 })).toBe(1);
    expect(computeWorkerCount({ hardwareConcurrency: 8, deviceMemory: 2, userAgent: "Android" })).toBe(1);
  });

  it("reduces later rounds when actual throughput is low", () => {
    const slow = { races: 200, elapsedMs: 2000 };
    expect(optimizerBudget(8, slow).ttSecond).toBe(8);
    expect(optimizerBudget(4, slow).cmRounds[2]).toBe(300);
    expect(optimizerBudget(8, { ...slow, elapsedMs: 200 }).ttTeams).toBe(6);
  });

  it("allows faster phones to increase sampling within the mobile cap", () => {
    const fast = { races: 200, elapsedMs: 200 };
    expect(optimizerBudget(2, fast).cmRounds[2]).toBe(600);
    expect(optimizerBudget(2, fast).ttTeams).toBe(4);
    expect(optimizerBudget(2, { ...fast, elapsedMs: 1 })).toEqual(optimizerBudget(2));
  });
});
