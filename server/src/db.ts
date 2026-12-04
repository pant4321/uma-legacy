import { mkdirSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { gunzipSync, gzipSync } from "node:zlib";
import { compactVeteransForSync, type RosterEnvelope } from "../../src/lib/queryApi";
import type { Veteran } from "../../src/types";

export type UserRow = {
  id: number;
  google_sub: string | null;
  email: string | null;
  name: string | null;
  handle: string;
  write_token_hash: string | null;
  created_at: string;
  updated_at: string;
};

const RESERVED_HANDLES = new Set([
  "admin",
  "api",
  "auth",
  "health",
  "me",
  "pairs",
  "query",
  "tt-calibration",
  "tt-score",
  "tt-team",
  "u",
  "veterans",
]);

export function normalizeHandle(raw: string): string | null {
  const cleaned = raw.trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9_-]{1,30}[a-z0-9]$/.test(cleaned)) return null;
  if (RESERVED_HANDLES.has(cleaned)) return null;
  return cleaned;
}

function slugCandidate(raw: string): string {
  const base = raw
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, "")
    .slice(0, 24);
  if (base.length >= 3 && !RESERVED_HANDLES.has(base)) return base;
  return "trainer";
}

export class UmaDatabase {
  readonly db: DatabaseSync;
  private rosterCache = new Map<number, RosterEnvelope>();
  private readonly maxCacheEntries = 50;

  constructor(dbPath: string) {
    if (dbPath !== ":memory:") {
      mkdirSync(path.dirname(dbPath), { recursive: true });
    }
    this.db = new DatabaseSync(dbPath);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA foreign_keys = ON;
      CREATE TABLE IF NOT EXISTS users (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        google_sub TEXT UNIQUE,
        email TEXT,
        name TEXT,
        handle TEXT UNIQUE NOT NULL,
        write_token_hash TEXT UNIQUE,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS rosters (
        user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        updated_at TEXT NOT NULL,
        count INTEGER NOT NULL,
        payload_gzip BLOB NOT NULL
      );
      CREATE TABLE IF NOT EXISTS kv_meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
    `);
  }

  close(): void {
    this.db.close();
  }

  ensurePrimaryUser(handle: string, email?: string): UserRow {
    const normalized = normalizeHandle(handle) ?? "pant";
    const existing = this.getUserByHandle(normalized);
    if (existing) {
      if (email && !existing.email) {
        this.db.prepare("UPDATE users SET email = ?, updated_at = ? WHERE id = ?").run(
          email.toLowerCase(),
          new Date().toISOString(),
          existing.id,
        );
        return this.getUserById(existing.id)!;
      }
      return existing;
    }
    const now = new Date().toISOString();
    const res = this.db
      .prepare(
        "INSERT INTO users (google_sub, email, name, handle, write_token_hash, created_at, updated_at) VALUES (NULL, ?, ?, ?, NULL, ?, ?)",
      )
      .run(email ? email.toLowerCase() : null, normalized, normalized, now, now);
    return this.getUserById(Number(res.lastInsertRowid))!;
  }

  getUserById(id: number): UserRow | null {
    return (this.db.prepare("SELECT * FROM users WHERE id = ?").get(id) as UserRow | undefined) ?? null;
  }

  getUserByHandle(handle: string): UserRow | null {
    const cleaned = handle.trim().toLowerCase();
    return (
      (this.db.prepare("SELECT * FROM users WHERE handle = ?").get(cleaned) as UserRow | undefined) ??
      null
    );
  }

  getUserByGoogleSub(sub: string): UserRow | null {
    return (
      (this.db.prepare("SELECT * FROM users WHERE google_sub = ?").get(sub) as UserRow | undefined) ??
      null
    );
  }

  getUserByWriteTokenHash(hash: string): UserRow | null {
    return (
      (this.db
        .prepare("SELECT * FROM users WHERE write_token_hash = ?")
        .get(hash) as UserRow | undefined) ?? null
    );
  }

  private allocateUniqueHandle(seed: string): string {
    const base = slugCandidate(seed);
    if (!this.getUserByHandle(base)) return base;
    for (let i = 2; i < 10000; i++) {
      const candidate = `${base.slice(0, 26)}-${i}`;
      if (!this.getUserByHandle(candidate)) return candidate;
    }
    return `trainer-${Date.now()}`;
  }

  upsertGoogleUser(
    profile: { sub: string; email?: string; emailVerified?: boolean; name?: string },
    primaryHandle: string,
    primaryEmail?: string,
  ): UserRow {
    const now = new Date().toISOString();
    const existing = this.getUserByGoogleSub(profile.sub);
    if (existing) {
      this.db
        .prepare("UPDATE users SET email = COALESCE(?, email), name = COALESCE(?, name), updated_at = ? WHERE id = ?")
        .run(
          profile.email ? profile.email.toLowerCase() : null,
          profile.name ?? null,
          now,
          existing.id,
        );
      return this.getUserById(existing.id)!;
    }

    // Auto-link primary account if verified email matches PRIMARY_EMAIL and not linked yet
    if (
      profile.email &&
      profile.emailVerified &&
      primaryEmail &&
      profile.email.toLowerCase() === primaryEmail.toLowerCase()
    ) {
      const primary = this.getUserByHandle(primaryHandle);
      if (primary && !primary.google_sub) {
        this.db
          .prepare("UPDATE users SET google_sub = ?, email = ?, name = COALESCE(?, name), updated_at = ? WHERE id = ?")
          .run(profile.sub, profile.email.toLowerCase(), profile.name ?? null, now, primary.id);
        return this.getUserById(primary.id)!;
      }
    }

    const seed = profile.name || profile.email?.split("@")[0] || "trainer";
    const handle = this.allocateUniqueHandle(seed);
    const res = this.db
      .prepare(
        "INSERT INTO users (google_sub, email, name, handle, write_token_hash, created_at, updated_at) VALUES (?, ?, ?, ?, NULL, ?, ?)",
      )
      .run(
        profile.sub,
        profile.email ? profile.email.toLowerCase() : null,
        profile.name ?? handle,
        handle,
        now,
        now,
      );
    return this.getUserById(Number(res.lastInsertRowid))!;
  }

  updateUserHandle(userId: number, rawHandle: string): { ok: true; user: UserRow } | { ok: false; error: string } {
    const normalized = normalizeHandle(rawHandle);
    if (!normalized) {
      return {
        ok: false,
        error: "Handle must be 3-32 lowercase letters, numbers, '-' or '_', and not reserved.",
      };
    }
    const taken = this.getUserByHandle(normalized);
    if (taken && taken.id !== userId) {
      return { ok: false, error: "That handle is already taken." };
    }
    this.db
      .prepare("UPDATE users SET handle = ?, updated_at = ? WHERE id = ?")
      .run(normalized, new Date().toISOString(), userId);
    return { ok: true, user: this.getUserById(userId)! };
  }

  setWriteTokenHash(userId: number, tokenHash: string): void {
    this.db
      .prepare("UPDATE users SET write_token_hash = ?, updated_at = ? WHERE id = ?")
      .run(tokenHash, new Date().toISOString(), userId);
  }

  saveRoster(userId: number, veteransInput: Veteran[]): { updatedAt: string; count: number } {
    const veterans = compactVeteransForSync(veteransInput);
    const updatedAt = new Date().toISOString();
    const envelope: RosterEnvelope = { updatedAt, count: veterans.length, veterans };
    const compressed = gzipSync(Buffer.from(JSON.stringify(envelope), "utf8"));
    this.db
      .prepare(
        `INSERT INTO rosters (user_id, updated_at, count, payload_gzip)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(user_id) DO UPDATE SET
           updated_at = excluded.updated_at,
           count = excluded.count,
           payload_gzip = excluded.payload_gzip`,
      )
      .run(userId, updatedAt, veterans.length, compressed);

    this.setCachedRoster(userId, envelope);
    return { updatedAt, count: veterans.length };
  }

  private setCachedRoster(userId: number, envelope: RosterEnvelope): void {
    if (this.rosterCache.has(userId)) {
      this.rosterCache.delete(userId);
    } else if (this.rosterCache.size >= this.maxCacheEntries) {
      const oldest = this.rosterCache.keys().next().value;
      if (oldest !== undefined) this.rosterCache.delete(oldest);
    }
    this.rosterCache.set(userId, envelope);
  }

  loadRoster(userId: number): RosterEnvelope | null {
    const cached = this.rosterCache.get(userId);
    if (cached) {
      // refresh LRU position
      this.rosterCache.delete(userId);
      this.rosterCache.set(userId, cached);
      return cached;
    }
    const row = this.db
      .prepare("SELECT payload_gzip FROM rosters WHERE user_id = ?")
      .get(userId) as { payload_gzip?: Uint8Array } | undefined;
    if (!row?.payload_gzip) return null;
    const json = gunzipSync(row.payload_gzip).toString("utf8");
    const parsed = JSON.parse(json) as RosterEnvelope;
    this.setCachedRoster(userId, parsed);
    return parsed;
  }

  getRosterMeta(userId: number): { updatedAt: string; count: number } | null {
    const row = this.db
      .prepare("SELECT updated_at, count FROM rosters WHERE user_id = ?")
      .get(userId) as { updated_at: string; count: number } | undefined;
    if (!row) return null;
    return { updatedAt: row.updated_at, count: row.count };
  }

  getMeta(key: string): string | null {
    const row = this.db.prepare("SELECT value FROM kv_meta WHERE key = ?").get(key) as
      | { value: string }
      | undefined;
    return row?.value ?? null;
  }

  setMeta(key: string, value: string): void {
    this.db
      .prepare(
        `INSERT INTO kv_meta (key, value) VALUES (?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      )
      .run(key, value);
  }
}
