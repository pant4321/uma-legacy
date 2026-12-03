import { ParseError } from "../../src/lib/parseDump";
import {
  buildUmaLegacyUrl,
  compactVeteransForSync,
  parseRosterText,
  runPairQuery,
  runVeteranQuery,
  type RosterEnvelope,
} from "../../src/lib/queryApi";
import type { SortKey } from "../../src/types";

export interface Env {
  ROSTER_KV: KVNamespace;
  WRITE_TOKEN?: string;
  UI_BASE_URL?: string;
}

const ROSTER_KEY = "roster:v1";
const ROSTER_META_KEY = "roster:meta";
const MAX_UPLOAD_BYTES = 15 * 1024 * 1024;

type RosterMeta = { updatedAt: string; count: number };

let cachedMeta: RosterMeta | null = null;
let cachedEnvelope: RosterEnvelope | null = null;

const READ_CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
  "Access-Control-Max-Age": "86400",
};

function jsonResponse(body: unknown, status = 200, extraHeaders: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body, null, 2), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...READ_CORS_HEADERS,
      ...extraHeaders,
    },
  });
}

function textResponse(body: string, status = 200): Response {
  return new Response(body, {
    status,
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "no-store",
      ...READ_CORS_HEADERS,
    },
  });
}

async function verifyBearerToken(headerValue: string | null, expectedToken: string | undefined): Promise<boolean> {
  if (!expectedToken || !headerValue) return false;
  const match = /^Bearer\s+(.+)$/i.exec(headerValue.trim());
  if (!match) return false;

  const encoder = new TextEncoder();
  const [givenHash, expectedHash] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(match[1])),
    crypto.subtle.digest("SHA-256", encoder.encode(expectedToken)),
  ]);
  const a = new Uint8Array(givenHash);
  const b = new Uint8Array(expectedHash);
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

async function loadRosterMeta(kv: KVNamespace): Promise<RosterMeta | null> {
  const raw = await kv.get(ROSTER_META_KEY, "text");
  if (!raw) return null;
  return JSON.parse(raw) as RosterMeta;
}

async function loadStoredRoster(kv: KVNamespace): Promise<RosterEnvelope | null> {
  const meta = await loadRosterMeta(kv);
  if (meta && cachedEnvelope && cachedMeta?.updatedAt === meta.updatedAt) {
    return cachedEnvelope;
  }
  const raw = await kv.get(ROSTER_KEY, "text");
  if (!raw) return null;
  const parsed = JSON.parse(raw) as RosterEnvelope;
  cachedMeta = meta ?? (parsed.updatedAt ? { updatedAt: parsed.updatedAt, count: parsed.veterans.length } : null);
  cachedEnvelope = parsed;
  return parsed;
}

function numParam(url: URL, key: string): number | undefined {
  const raw = url.searchParams.get(key);
  if (!raw) return undefined;
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function formatQueryText(
  uiUrl: string,
  res: ReturnType<typeof runVeteranQuery>,
  updatedAt?: string,
): string {
  const lines = [
    `Updated: ${updatedAt ?? "unknown"} | Roster: ${res.totalRoster} | Matches: ${res.totalMatches}`,
    `UI: ${uiUrl}`,
    "",
  ];
  res.results.forEach((r, idx) => {
    const aff = r.affinity !== null ? `${r.grade ?? ""}${r.affinity}` : "-";
    const blues = r.treeBlues.map((s) => `${s.name} ${s.stars}★`).join(", ");
    const pinks = r.treePinks.map((s) => `${s.name} ${s.stars}★`).join(", ");
    const whites = r.treeWhites.slice(0, 8).map((s) => `${s.name} ${s.stars}★`).join(", ");
    lines.push(
      `${idx + 1}. ${r.name} [${r.title}] (ID ${r.id}, ${r.rankScore}, G1 ${r.g1Wins}, ${r.createdText}) | Score ${r.priorityScore} | Aff ${aff}`,
    );
    lines.push(`   Blue: ${blues || "-"} | Pink: ${pinks || "-"}`);
    lines.push(`   White (${r.whiteCount}, ${r.whiteStars}★): ${whites || "-"}`);
  });
  return lines.join("\n");
}

function formatPairsText(
  uiUrl: string,
  res: ReturnType<typeof runPairQuery>,
  updatedAt?: string,
): string {
  const lines = [
    `Updated: ${updatedAt ?? "unknown"} | Roster: ${res.totalRoster} | Pairs: ${res.totalPairs}`,
    `UI: ${uiUrl}`,
    "",
  ];
  res.results.forEach((p, idx) => {
    const blues = p.blueSummary.map((s) => `${s.name} ${s.stars}★`).join(", ");
    const pinks = p.pinkSummary.map((s) => `${s.name} ${s.stars}★`).join(", ");
    const hits = p.matchedPriorities.map((h) => `${h.kind} ${h.totalStars}★ (${h.inheritPct}%)`).join(", ");
    lines.push(
      `${idx + 1}. ${p.p1.name} (ID ${p.p1.id}, ${p.p1.rankScore}) + ${p.p2.name} (ID ${p.p2.id}, ${p.p2.rankScore}) | Score ${p.combinedScore} | ${p.grade}${p.affinity}`,
    );
    lines.push(`   Blue: ${blues || "-"} | Pink: ${pinks || "-"} | Whites: ${p.whiteCount} (${p.whiteStars}★)`);
    if (hits) lines.push(`   Priorities: ${hits}`);
  });
  return lines.join("\n");
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: READ_CORS_HEADERS });
    }

    const url = new URL(request.url);

    if (request.method === "PUT" && url.pathname === "/veterans") {
      if (!env.WRITE_TOKEN) {
        return jsonResponse({ error: "Server WRITE_TOKEN is not configured." }, 503);
      }
      const authorized = await verifyBearerToken(request.headers.get("Authorization"), env.WRITE_TOKEN);
      if (!authorized) {
        return jsonResponse({ error: "Unauthorized" }, 401);
      }
      const contentLength = Number(request.headers.get("Content-Length") ?? "0");
      if (contentLength > MAX_UPLOAD_BYTES) {
        return jsonResponse({ error: "Payload exceeds 15 MB limit." }, 413);
      }
      const bodyText = await request.text();
      if (new TextEncoder().encode(bodyText).byteLength > MAX_UPLOAD_BYTES) {
        return jsonResponse({ error: "Payload exceeds 15 MB limit." }, 413);
      }
      try {
        const veterans = compactVeteransForSync(parseRosterText(bodyText));
        const updatedAt = new Date().toISOString();
        const envelope: RosterEnvelope = {
          updatedAt,
          count: veterans.length,
          veterans,
        };
        const meta: RosterMeta = { updatedAt, count: veterans.length };
        await Promise.all([
          env.ROSTER_KV.put(ROSTER_KEY, JSON.stringify(envelope)),
          env.ROSTER_KV.put(ROSTER_META_KEY, JSON.stringify(meta)),
        ]);
        cachedMeta = meta;
        cachedEnvelope = envelope;
        return jsonResponse({ ok: true, updatedAt, count: veterans.length });
      } catch (err) {
        const message = err instanceof ParseError ? err.message : "Invalid roster payload.";
        return jsonResponse({ error: message }, 400);
      }
    }

    if (request.method !== "GET") {
      return jsonResponse({ error: "Method not allowed" }, 405);
    }

    if (url.pathname === "/" || url.pathname === "/health") {
      const meta = await loadRosterMeta(env.ROSTER_KV);
      const fallback = meta ? null : await loadStoredRoster(env.ROSTER_KV);
      const count = meta?.count ?? fallback?.veterans?.length ?? 0;
      const updatedAt = meta?.updatedAt ?? fallback?.updatedAt ?? null;
      return jsonResponse({
        ok: true,
        hasRoster: count > 0,
        updatedAt,
        count,
        endpoints: ["/veterans", "/query", "/pairs"],
      });
    }

    const stored = await loadStoredRoster(env.ROSTER_KV);
    if (!stored || !Array.isArray(stored.veterans) || stored.veterans.length === 0) {
      return jsonResponse({ error: "No roster uploaded yet." }, 404);
    }

    if (url.pathname === "/veterans") {
      return jsonResponse(stored);
    }

    const dataUrl = `${url.origin}/veterans`;

    if (url.pathname === "/query") {
      const uql = url.searchParams.get("uql") ?? undefined;
      const target = url.searchParams.get("target") ?? undefined;
      const q = url.searchParams.get("q") ?? undefined;
      const sort = (url.searchParams.get("sort") as SortKey | null) ?? undefined;
      const res = runVeteranQuery(stored.veterans, {
        uql,
        target,
        q,
        sort,
        limit: numParam(url, "limit"),
        minAffinity: numParam(url, "minAffinity"),
      });
      const uiUrl = buildUmaLegacyUrl({
        uiBaseUrl: env.UI_BASE_URL,
        dataUrl,
        uql,
        target,
        q,
      });
      if (url.searchParams.get("format") === "text") {
        return textResponse(formatQueryText(uiUrl, res, stored.updatedAt));
      }
      return jsonResponse({ updatedAt: stored.updatedAt ?? null, uiUrl, ...res });
    }

    if (url.pathname === "/pairs") {
      const target = url.searchParams.get("target") ?? "";
      if (!target.trim()) {
        return jsonResponse({ error: "Query parameter 'target' is required for /pairs." }, 400);
      }
      const uql = url.searchParams.get("uql") ?? undefined;
      const res = runPairQuery(stored.veterans, {
        target,
        uql,
        limit: numParam(url, "limit"),
        minAffinity: numParam(url, "minAffinity"),
        fixedPartnerId: numParam(url, "fixedPartnerId"),
      });
      const uiUrl = buildUmaLegacyUrl({
        uiBaseUrl: env.UI_BASE_URL,
        dataUrl,
        uql,
        target,
      });
      if (url.searchParams.get("format") === "text") {
        return textResponse(formatPairsText(uiUrl, res, stored.updatedAt));
      }
      return jsonResponse({ updatedAt: stored.updatedAt ?? null, uiUrl, ...res });
    }

    return jsonResponse({ error: "Not found" }, 404);
  },
};
