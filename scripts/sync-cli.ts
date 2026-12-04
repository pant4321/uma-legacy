import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { compactVeteransForSync, parseRosterText } from "../src/lib/queryApi";
import { buildCompactCalibrationBundle, type RawSkillRecord } from "../src/lib/teamTrials";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const STATE_PATH = path.join(ROOT, ".sync-state.json");

const DEFAULT_CAL_URL =
  "https://raw.githubusercontent.com/daftuyda/UmaTools/main/public/assets/team-trials-calibration.json";
const DEFAULT_SKILLS_URL =
  "https://raw.githubusercontent.com/daftuyda/UmaTools/main/public/assets/skills_all.json";

type SyncState = {
  lastHash?: string;
  file?: string;
  updatedAt?: string;
  calEtag?: string;
  skillsEtag?: string;
  calGeneratedAt?: string | null;
};

function loadEnvLocal(): void {
  for (const name of [".env.local", ".env"]) {
    const filePath = path.join(ROOT, name);
    if (!existsSync(filePath)) continue;
    for (const line of readFileSync(filePath, "utf8").split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const eq = trimmed.indexOf("=");
      if (eq <= 0) continue;
      const key = trimmed.slice(0, eq).trim();
      let val = trimmed.slice(eq + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      if (!process.env[key]) process.env[key] = val;
    }
  }
}

function parseArgs(argv: string[]) {
  const out = { file: "", force: false, calOnly: false, skipCal: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--file" && argv[i + 1]) out.file = argv[++i];
    else if (arg === "--force") out.force = true;
    else if (arg === "--cal") out.calOnly = true;
    else if (arg === "--no-cal") out.skipCal = true;
  }
  return out;
}

function resolveDumpFile(explicitFile: string): string {
  if (explicitFile) return path.resolve(explicitFile);
  if (process.env.UMA_VETERANS_FILE) return path.resolve(process.env.UMA_VETERANS_FILE);

  const home = os.homedir();
  const candidates = [
    path.join(home, "Documents", "honse-tracker", "veterans.json"),
    path.join(home, "Downloads", "trained_chara_data.json"),
  ];
  const existing = candidates
    .filter((p) => existsSync(p))
    .map((p) => ({ path: p, mtime: statSync(p).mtimeMs }))
    .sort((a, b) => b.mtime - a.mtime);

  return existing[0]?.path ?? candidates[0];
}

function loadSyncState(): SyncState {
  try {
    if (!existsSync(STATE_PATH)) return {};
    return JSON.parse(readFileSync(STATE_PATH, "utf8")) as SyncState;
  } catch {
    return {};
  }
}

async function fetchWithEtag<T>(
  url: string,
  prevEtag?: string,
  force = false,
): Promise<{ status: "unchanged" | "updated"; etag?: string; data?: T }> {
  const headers: Record<string, string> = {};
  if (!force && prevEtag) headers["If-None-Match"] = prevEtag;
  const res = await fetch(url, { headers });
  if (res.status === 304) {
    return { status: "unchanged", etag: prevEtag };
  }
  if (!res.ok) {
    throw new Error(`Failed to fetch ${url} (${res.status})`);
  }
  const etag = res.headers.get("etag") ?? undefined;
  const data = (await res.json()) as T;
  return { status: "updated", etag, data };
}

async function syncCalibrationIfChanged(
  workerUrl: string,
  writeToken: string,
  state: SyncState,
  force: boolean,
): Promise<Partial<SyncState>> {
  const calUrl = process.env.UMA_TT_CALIBRATION_URL || DEFAULT_CAL_URL;
  const skillsUrl = process.env.UMA_TT_SKILLS_URL || DEFAULT_SKILLS_URL;

  const [calRes, skRes] = await Promise.all([
    fetchWithEtag<Parameters<typeof buildCompactCalibrationBundle>[0]>(calUrl, state.calEtag, force),
    fetchWithEtag<RawSkillRecord[]>(skillsUrl, state.skillsEtag, force),
  ]);

  if (!force && calRes.status === "unchanged" && skRes.status === "unchanged") {
    console.log("Calibration already up to date (304 Not Modified).");
    return {};
  }

  // If only one changed on conditional GET, fetch the other unconditionally so bundle is complete
  const rawCal =
    calRes.status === "updated"
      ? calRes.data!
      : (await fetchWithEtag<Parameters<typeof buildCompactCalibrationBundle>[0]>(calUrl, undefined, true)).data!;
  const rawSkills =
    skRes.status === "updated"
      ? skRes.data!
      : (await fetchWithEtag<RawSkillRecord[]>(skillsUrl, undefined, true)).data!;

  const bundle = buildCompactCalibrationBundle(rawCal, rawSkills);
  const payload = JSON.stringify(bundle);
  const putRes = await fetch(`${workerUrl}/tt-calibration`, {
    method: "PUT",
    headers: {
      Authorization: `Bearer ${writeToken}`,
      "Content-Type": "application/json",
    },
    body: payload,
  });
  const putText = await putRes.text();
  if (!putRes.ok) {
    throw new Error(`Calibration upload failed (${putRes.status}): ${putText}`);
  }
  const sizeKb = Math.round(Buffer.byteLength(payload, "utf8") / 1024);
  console.log(
    `Uploaded TT calibration (${sizeKb} KB, ${Object.keys(bundle.skills).length} skills, ${Object.keys(bundle.skillMeta).length} meta)`,
  );
  return {
    calEtag: calRes.etag ?? state.calEtag,
    skillsEtag: skRes.etag ?? state.skillsEtag,
    calGeneratedAt: bundle.generatedAt,
  };
}

async function main() {
  loadEnvLocal();
  const args = parseArgs(process.argv.slice(2));
  const workerUrl = (process.env.UMA_WORKER_URL || "").replace(/\/+$/, "");
  const writeToken = process.env.UMA_WRITE_TOKEN || "";

  if (!workerUrl || !writeToken) {
    console.error("Missing UMA_WORKER_URL or UMA_WRITE_TOKEN in .env.local.");
    process.exit(1);
  }

  let state = loadSyncState();

  if (!args.calOnly) {
    const targetFile = resolveDumpFile(args.file);
    if (!existsSync(targetFile)) {
      console.error(`Dump file not found: ${targetFile}`);
      process.exit(1);
    }

    const raw = await readFile(targetFile, "utf8");
    const veterans = compactVeteransForSync(parseRosterText(raw));
    const payload = JSON.stringify({ veterans });
    const hash = createHash("sha256").update(payload).digest("hex");

    if (!args.force && state.lastHash === hash) {
      console.log(`Roster already up to date (${veterans.length} veterans). Use --force to re-upload.`);
    } else {
      const res = await fetch(`${workerUrl}/veterans`, {
        method: "PUT",
        headers: {
          Authorization: `Bearer ${writeToken}`,
          "Content-Type": "application/json",
        },
        body: payload,
      });

      const text = await res.text();
      if (!res.ok) {
        throw new Error(`Upload failed (${res.status}): ${text}`);
      }

      state = {
        ...state,
        lastHash: hash,
        file: targetFile,
        updatedAt: new Date().toISOString(),
      };
      const sizeKb = Math.round(Buffer.byteLength(payload, "utf8") / 1024);
      console.log(`Uploaded ${veterans.length} veterans (${sizeKb} KB) from ${targetFile}`);
    }
  }

  if (!args.skipCal) {
    try {
      const calPatch = await syncCalibrationIfChanged(workerUrl, writeToken, state, args.force || args.calOnly);
      state = { ...state, ...calPatch };
    } catch (err) {
      console.warn(`Calibration sync skipped: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  await writeFile(STATE_PATH, JSON.stringify(state, null, 2));
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
