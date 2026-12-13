// @vitest-environment jsdom
import { act, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import App from "./App";
import { clearRunHistories, forgetRun } from "./lib/optimizerSession";

const { optimize, cm, score, lab } = vi.hoisted(() => ({ optimize: vi.fn(), cm: vi.fn(), score: vi.fn(), lab: vi.fn() }));
vi.mock("./lib/storage", () => ({
  loadPresets: async () => [],
  saveRoster: async () => {},
  loadRoster: async () => [1, 2, 3, 4].map(id => ({
    id, charaId: id, cardId: id, rankScore: 15000, name: "Runner " + id, title: "",
    skills: [], sparks: [], family: [], aptitudes: { turf: 7, middle: 7, nige: 7 },
  })),
}));
vi.mock("./lib/filter", async importOriginal => ({
  ...await importOriginal<object>(), enrichVeterans: (v: unknown) => v, evaluateRoster: () => null,
}));
vi.mock("./lib/windowApi", () => ({ registerWindowApi: () => {} }));
vi.mock("./components/CloudAccountBar", () => ({ CloudAccountBar: () => null, DEFAULT_CLOUD_API_ORIGIN: "" }));
vi.mock("./lib/ttWasmClient", () => ({ runWasmOptimizeTeam: optimize, runWasmScoreTeam: score }));
vi.mock("./lib/cmWasmClient", () => ({
  runCmTeamOptimizer: cm, runCmEvalLab: lab,
  fetchCmPresetIndex: async () => ({ currentCmId: 1, presets: [{ cmId: 1 }] }),
  fetchCmPreset: async () => ({ meta: { cmId: 1, ground: 1 }, teams: [] }),
}));

let root: Root;
const el = document.createElement("div");
async function mount() {
  root = createRoot(el);
  await act(async () => root.render(<StrictMode><App /></StrictMode>));
}
async function click(label: string) {
  const button = Array.from(el.querySelectorAll("button")).find(b => b.textContent?.includes(label));
  expect(button, label).toBeDefined();
  await act(async () => button!.click());
}
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  window.history.replaceState(null, "", "?tab=tt");
});
afterEach(async () => {
  await act(async () => root.unmount());
  clearRunHistories();
  forgetRun("tt");
  forgetRun("cm");
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

it("keeps both optimizers mounted across tab changes and restores completed runs on reload", async () => {
  let finish!: (value: unknown) => void;
  optimize.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
  cm.mockResolvedValue({ topComps: [], screen: { aces: [], supports: [] }, totalCompsTested: 12, elapsedMs: 1200 });
  await mount();
  await click("Optimize Team");
  await click("Champions Meeting");
  await click("Optimize 3-Uma Team");
  await act(async () => finish({ tracks: {}, warnings: [], meanScore: 123456, maxScore: 1, p90Score: 1, totalRating: 1, avgRating: 1 }));
  await click("Team Trials");
  expect(el.textContent).toContain("Re-optimize Team");
  await act(async () => root.unmount());
  await mount();
  expect(el.textContent).toContain("Re-optimize Team");
  await click("Champions Meeting");
  expect(el.textContent).toContain("Screening details");
  expect(optimize).toHaveBeenCalledTimes(1);
  expect(cm).toHaveBeenCalledTimes(1);
});

it("restarts an interrupted optimization only once on reload", async () => {
  optimize.mockImplementation(() => new Promise(() => {}));
  await mount();
  await click("Optimize Team");
  await act(async () => root.unmount());
  await mount();
  expect(optimize).toHaveBeenCalledTimes(2);
});

it("resumes CM on refresh and never revives a cancelled run", async () => {
  cm.mockImplementation(() => new Promise(() => {}));
  await mount();
  await click("Champions Meeting");
  await click("Optimize 3-Uma Team");
  await click("Team Trials");
  expect(cm.mock.calls[0][2].aborted).toBe(false);
  await click("Champions Meeting");
  await act(async () => root.unmount());
  await mount();
  expect(cm).toHaveBeenCalledTimes(2);
  await click("Cancel");
  await act(async () => root.unmount());
  await mount();
  expect(cm).toHaveBeenCalledTimes(2);
});

async function choose(selector: string, value: string) {
  const select = el.querySelector<HTMLSelectElement>(selector)!;
  await act(async () => {
    select.value = value;
    expect(select.value).toBe(value);
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

it("reuses the original TT score when swapping back after a refresh", async () => {
  const result = (id: number) => ({
    meanScore: 100000 + id, p90Score: 5, maxScore: 10, totalRating: 1, avgRating: 1, warnings: [],
    tracks: { medium: {
      trackRating: 1, avgBaseScore: 1, avgSkillPts: 1, winPct: 1, trioPct: 1, top5AllPct: 1,
      runners: [{ id, name: "Runner " + id, style: "front", isAce: true, rankScore: 1, avgIndivPts: 1,
        avgSkillPts: 1, avgFinish: 1, top3Pct: 1, rushPct: 1 }],
    } },
  });
  optimize.mockResolvedValue(result(1));
  score.mockResolvedValue(result(2));
  await mount();
  await click("Optimize Team");
  await choose('select[aria-label^="Swap Runner 1"]', "2:front");
  await act(async () => root.unmount());
  await mount();
  await choose('select[aria-label^="Swap Runner 2"]', "1:front");
  expect(el.querySelector('select[aria-label^="Swap Runner 1"]')).toBeTruthy();
  expect(score).toHaveBeenCalledTimes(1);
  expect(optimize).toHaveBeenCalledTimes(1);
});

it("restores CM results when returning to a previous lock", async () => {
  cm.mockResolvedValue({ topComps: [], screen: { aces: [], supports: [] }, totalCompsTested: 12, elapsedMs: 1200 });
  await mount();
  await click("Champions Meeting");
  await click("Lock Umas");
  const label = Array.from(el.querySelectorAll("label")).find(l => l.textContent?.includes("Lock Slot 1"))!;
  await act(async () => label.querySelector("input")!.click());
  const selector = 'select[aria-label="Lock slot 1 veteran"]';
  await choose(selector, "1");
  await click("Optimize 3-Uma Team");
  await choose(selector, "2");
  expect(el.textContent).not.toContain("Screening details");
  await click("Optimize 3-Uma Team");
  await choose(selector, "1");
  expect(el.textContent).toContain("Screening details");
  await click("Optimize 3-Uma Team");
  expect(cm).toHaveBeenCalledTimes(2);
});

it("only simulates the missing CM Lab team and respects changes in race count", async () => {
  lab.mockImplementation(async ({ comps, races }) => comps.map((c: object) => ({
    ...c, races, teamWins: 100, winsByArchetype: {}, memberWins: [1,2,3], memberTop3: [1,2,3],
    memberHpSurvived: [1,2,3], memberFullSpurt: [1,2,3], memberUniqueProcs: [1,2,3],
  })));
  await mount();
  await click("Champions Meeting");
  await click("Ace A/B Lab");
  await click("Evaluate Team");
  const toggle = Array.from(el.querySelectorAll("label")).find(l => l.textContent?.includes("Compare 1-slot"))!;
  await act(async () => toggle.querySelector("input")!.click());
  await click("Compare A/B");
  expect(lab.mock.calls[1][0].comps.map((c: { id: string }) => c.id)).toEqual(["swap"]);
  await act(async () => toggle.querySelector("input")!.click());
  await click("Evaluate Team");
  expect(lab).toHaveBeenCalledTimes(2);
  const races = Array.from(el.querySelectorAll("label")).find(l => l.textContent?.startsWith("Races"))!.querySelector("select")!;
  await act(async () => {
    races.value = "200";
    races.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await click("Evaluate Team");
  expect(lab).toHaveBeenCalledTimes(3);
  expect(lab.mock.calls[2][0].races).toBe(200);
});

it("places a single mobile run action after the CM settings and starts with filters closed", async () => {
  const screen = await import("./lib/useSmallScreen");
  const small = vi.spyOn(screen, "useSmallScreen").mockReturnValue(true);
  vi.stubGlobal("IntersectionObserver", class { observe() {} disconnect() {} });
  try {
    await mount();
    const labels = () => Array.from(el.querySelectorAll("button"), button => button.textContent);
    expect(labels().filter(text => text === "Optimize Team")).toHaveLength(1);
    await click("Legacy Search");
    await click("Show filters");
    await click("Hide filters");
    await click("Champions Meeting");
    await click("Lock Umas");
    const buttons = labels();
    expect(buttons.filter(text => text === "Optimize 3-Uma Team")).toHaveLength(1);
    expect(el.textContent).toContain("Lock Slot 2");
    expect(el.textContent!.indexOf("Optimize 3-Uma Team")).toBeGreaterThan(el.textContent!.indexOf("Lock Slot 2"));
    await click("Ace A/B Lab");
    expect(labels().filter(text => text?.includes("Evaluate Team"))).toHaveLength(1);
  } finally {
    small.mockRestore();
  }
});

it("shows the CM search trace and reuses a finalist at the exact Lab race count", async () => {
  const team = { id: "refine_1", vetIds: [1, 2, 3], styles: [4, 3, 2] };
  cm.mockResolvedValue({
    screen: { aces: [], supports: [] }, elapsedMs: 1000, totalCompsTested: 1,
    topComps: [{
      ...team, races: 600, teamWins: 246, winsByArchetype: {}, memberWins: [0, 0, 246],
      memberTop3: [0, 0, 300], memberHpSurvived: [0, 0, 600],
      memberFullSpurt: [0, 0, 500], memberUniqueProcs: [0, 0, 400],
    }],
    trace: { snapshot: "test", locked: [], teams: [
      { ...team, source: "refinement", rounds: [{ rank: 61, wins: 13, races: 45 }] },
    ] },
  });
  await mount();
  await click("Champions Meeting");
  await click("Optimize 3-Uma Team");
  const summary = Array.from(el.querySelectorAll("summary")).find(s => s.textContent?.includes("Search trace"))!;
  await act(async () => {
    summary.parentElement!.setAttribute("open", "");
    summary.parentElement!.dispatchEvent(new Event("toggle"));
  });
  expect(el.textContent).toContain("13/45 wins");
  await click("Open in A/B Lab");
  expect(el.textContent).toContain("246/600 wins");
  await click("Evaluate Team (600)");
  expect(lab).not.toHaveBeenCalled();
});
