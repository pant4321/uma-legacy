// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { forgetRun, readRun, rosterFingerprint, RunSession } from "./optimizerSession";
import type { Veteran } from "../types";

afterEach(() => {
  forgetRun("tt");
  forgetRun("cm");
  vi.restoreAllMocks();
});

it("restores completed batches, preserves budgets and drops intermediate data at completion", async () => {
  const cfg = { tier: "graded_a" };
  const first = new RunSession("cm", "a", cfg);
  const work = vi.fn(async () => "result");
  await first.batch("round-1", work);
  first.remember("budget", 300);
  const resume = new RunSession("cm", "a", cfg, true);
  expect(await resume.batch("round-1", work)).toBe("result");
  expect(work).toHaveBeenCalledTimes(1);
  expect(resume.remember("budget", 1000)).toBe(300);
  resume.finish({ wins: 25 });
  expect(readRun("cm", "a")).toEqual({ roster: "a", config: cfg, result: { wins: 25 } });
  expect(readRun("cm", "b")).toBeNull();
});

it("ignores stale completions, mismatched settings and cancelled jobs", async () => {
  const first = new RunSession("tt", "a", { mood: 4 });
  await first.batch("r1", async () => "old");
  const next = new RunSession("tt", "a", { mood: 5 }, true);
  expect(await next.batch("r1", async () => "new")).toBe("new");
  first.finish("late");
  expect(readRun("tt", "a")?.result).toBeUndefined();
  next.cancel();
  next.finish("cancelled");
  expect(readRun("tt", "a")).toBeNull();
});

it("detects changes within a roster without relying on the first and last ID", () => {
  const vets = [1, 2, 3].map(id => ({ id, speed: 800 })) as Veteran[];
  const key = rosterFingerprint(vets);
  vets[1].speed++;
  expect(rosterFingerprint(vets)).not.toBe(key);
});

it("continues running when session storage is unavailable", async () => {
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("quota"); });
  const run = new RunSession("cm", "a", {});
  expect(await run.batch("screen", async () => "ok")).toBe("ok");
  run.finish("ok");
});
