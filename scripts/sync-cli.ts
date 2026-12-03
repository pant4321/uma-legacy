import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { compactVeteransForSync, parseRosterText } from "../src/lib/queryApi";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const STATE_PATH = path.join(ROOT, ".sync-state.json");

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
  const out = { file: "", force: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--file" && argv[i + 1]) out.file = argv[++i];
    else if (arg === "--force") out.force = true;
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

function loadSyncState(): { lastHash?: string } {
  try {
    if (!existsSync(STATE_PATH)) return {};
    return JSON.parse(readFileSync(STATE_PATH, "utf8")) as { lastHash?: string };
  } catch {
    return {};
  }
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

  const targetFile = resolveDumpFile(args.file);
  if (!existsSync(targetFile)) {
    console.error(`Dump file not found: ${targetFile}`);
    process.exit(1);
  }

  const raw = await readFile(targetFile, "utf8");
  const veterans = compactVeteransForSync(parseRosterText(raw));
  const payload = JSON.stringify({ veterans });
  const hash = createHash("sha256").update(payload).digest("hex");

  const prev = loadSyncState();
  if (!args.force && prev.lastHash === hash) {
    console.log(`Already up to date (${veterans.length} veterans). Use --force to re-upload.`);
    return;
  }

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

  await writeFile(
    STATE_PATH,
    JSON.stringify({ lastHash: hash, file: targetFile, updatedAt: new Date().toISOString() }, null, 2),
  );
  const sizeKb = Math.round(Buffer.byteLength(payload, "utf8") / 1024);
  console.log(`Uploaded ${veterans.length} veterans (${sizeKb} KB) from ${targetFile}`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
