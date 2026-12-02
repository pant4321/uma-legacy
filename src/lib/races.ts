import scenariosData from "../data/scenarios.json";

export const SCENARIO_NAMES: Record<number, string> = Object.fromEntries(
  Object.entries(scenariosData as Record<string, string>).map(([id, name]) => [Number(id), name]),
);

export const G1_RACE_SADDLES: Record<number, string> = {
  10: "Arima Kinen",
  11: "Japan Cup",
  12: "Tokyo Yushun (Japanese Derby)",
  13: "Tenno Sho (Spring)",
  14: "Takarazuka Kinen",
  15: "Tenno Sho (Autumn)",
  16: "Kikuka Sho",
  17: "Osaka Hai",
  18: "Satsuki Sho",
  19: "Japanese Oaks",
  20: "Takamatsunomiya Kinen",
  21: "Yasuda Kinen",
  22: "Sprinters Stakes",
  23: "Mile Championship",
  24: "Oka Sho",
  25: "Victoria Mile",
  26: "Queen Elizabeth II Cup",
  27: "NHK Mile Cup",
  28: "Shuka Sho",
  29: "Champions Cup",
  30: "February Stakes",
  31: "JBC Classic",
  32: "Tokyo Daishoten",
  33: "Asahi Hai Futurity Stakes",
  34: "Hopeful Stakes",
  35: "Hanshin Juvenile Fillies",
  36: "Teio Sho",
  37: "JBC Sprint",
  38: "Japan Dirt Derby",
  39: "JBC Ladies' Classic",
  165: "Kawasaki Kinen",
  166: "Zen-Nippon Junior Yushun",
  167: "Kashiwa Kinen",
  168: "M.C. Nambu Hai",
};

const G1_SADDLE_ID_SET = new Set<number>(Object.keys(G1_RACE_SADDLES).map(Number));

const RACE_ALIASES: Record<number, string[]> = {
  12: ["derby", "japanese derby", "tokyo yushun"],
  11: ["japan c", "japan cup"],
  21: ["yasuda"],
  22: ["sprinters", "sprinters s"],
  23: ["mile ch", "mile cs"],
  26: ["qe2", "qeii", "queen elizabeth"],
  27: ["nhk mile", "nhk mile c"],
  29: ["champions", "champions c"],
  30: ["february", "february s"],
  33: ["asahi hai", "asahi hai fs"],
  34: ["hopeful", "hopeful s"],
  35: ["hanshin jf", "hanshin juvenile fillies"],
  38: ["jd derby", "jdd", "japan dirt derby"],
  39: ["jbc l classic", "jbc ladies classic"],
  168: ["mc nambu hai", "nambu hai"],
};

export function isG1SaddleId(id: number): boolean {
  return G1_SADDLE_ID_SET.has(id);
}

export function g1SaddlesOnly(ids: readonly number[] | undefined): number[] {
  if (!ids?.length) return [];
  const unique = new Set<number>();
  for (const id of ids) {
    if (G1_SADDLE_ID_SET.has(id)) unique.add(id);
  }
  return [...unique];
}

export function g1SaddleCount(ids: readonly number[] | undefined): number {
  return g1SaddlesOnly(ids).length;
}

export function g1RaceName(id: number): string {
  return G1_RACE_SADDLES[id] ?? `Race #${id}`;
}

export function scenarioName(id: number | undefined): string {
  if (!id) return "";
  return SCENARIO_NAMES[id] ?? `Scenario ${id}`;
}

export function allScenarios(): { id: number; name: string }[] {
  return Object.entries(SCENARIO_NAMES)
    .map(([id, name]) => ({ id: Number(id), name }))
    .sort((a, b) => a.id - b.id);
}

export function allG1Races(): { id: number; name: string }[] {
  return Object.entries(G1_RACE_SADDLES)
    .map(([id, name]) => ({ id: Number(id), name }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

function cleanText(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

export function resolveScenarioId(raw: string | number): number | null {
  if (typeof raw === "number" && Number.isFinite(raw)) return Math.trunc(raw);
  const s = String(raw).trim();
  if (/^\d+$/.test(s)) return Number(s);
  const needle = cleanText(s);
  if (!needle) return null;
  for (const [id, name] of Object.entries(SCENARIO_NAMES)) {
    const clean = cleanText(name);
    if (clean === needle || clean.includes(needle)) return Number(id);
  }
  if (needle === "ura" || needle === "ura finals") return 1;
  if (needle === "aoharu" || needle === "aoharu hai") return 2;
  if (needle === "grand live") return 3;
  if (needle === "mant" || needle === "make a new track") return 4;
  if (needle === "gm") return 5;
  if (needle === "larc") return 6;
  return null;
}

export function resolveSaddleId(raw: string | number): number | null {
  if (typeof raw === "number" && Number.isFinite(raw)) return Math.trunc(raw);
  const s = String(raw).trim();
  if (/^\d+$/.test(s)) return Number(s);
  const needle = cleanText(s);
  if (!needle) return null;
  for (const [idStr, name] of Object.entries(G1_RACE_SADDLES)) {
    const id = Number(idStr);
    if (cleanText(name) === needle) return id;
    const aliases = RACE_ALIASES[id];
    if (aliases?.some((a) => cleanText(a) === needle)) return id;
  }
  for (const [idStr, name] of Object.entries(G1_RACE_SADDLES)) {
    if (cleanText(name).includes(needle)) return Number(idStr);
  }
  return null;
}
