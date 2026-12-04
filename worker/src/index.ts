import { ParseError } from "../../src/lib/parseDump";
import {
  buildUmaLegacyUrl,
  compactVeteransForSync,
  parseRosterText,
  runPairQuery,
  runVeteranQuery,
  type RosterEnvelope,
} from "../../src/lib/queryApi";
import {
  buildCompactCalibrationBundle,
  emptyCalibrationBundle,
  optimizeTeamTrials,
  scoreCustomTeamTrials,
  TT_STYLE_LABELS,
  TT_STYLES,
  TT_TRACK_LABELS,
  TT_TRACKS,
  type CalibrationBundle,
  type CustomSlotInput,
  type RawSkillRecord,
  type TtLockSpec,
  type TtMode,
  type TtStatsWeight,
  type TtStyle,
  type TtTeamResult,
  type TtTrack,
} from "../../src/lib/teamTrials";
import type { SortKey } from "../../src/types";

export interface Env {
  ROSTER_KV: KVNamespace;
  WRITE_TOKEN?: string;
  UI_BASE_URL?: string;
  TT_CALIBRATION_URL?: string;
  TT_SKILLS_URL?: string;
}

const ROSTER_KEY = "roster:v1";
const ROSTER_META_KEY = "roster:meta";
const TT_CAL_CACHE_KEY = "tt:calibration:v1";
const TT_CAL_TTL_SECONDS = 24 * 60 * 60;
const MAX_UPLOAD_BYTES = 15 * 1024 * 1024;
const TT_MEMO_MAX = 32;

type RosterMeta = { updatedAt: string; count: number };

let cachedMeta: RosterMeta | null = null;
let cachedEnvelope: RosterEnvelope | null = null;
let cachedCalibration: { fetchedAt: number; bundle: CalibrationBundle } | null = null;
const ttTeamMemo = new Map<string, TtTeamResult>();

const READ_CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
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
  ttTeamMemo.clear();
  return parsed;
}

async function loadCalibrationBundle(env: Env, forceRefresh = false): Promise<CalibrationBundle> {
  const now = Date.now();
  if (!forceRefresh && cachedCalibration && now - cachedCalibration.fetchedAt < TT_CAL_TTL_SECONDS * 1000) {
    return cachedCalibration.bundle;
  }

  if (!forceRefresh) {
    const kvRaw = await env.ROSTER_KV.get(TT_CAL_CACHE_KEY, "text");
    if (kvRaw) {
      try {
        const parsed = JSON.parse(kvRaw) as CalibrationBundle;
        cachedCalibration = { fetchedAt: now, bundle: parsed };
        return parsed;
      } catch {
        // ignore corrupt cache entry and refresh
      }
    }
  }

  if (!env.TT_CALIBRATION_URL && !env.TT_SKILLS_URL) {
    return emptyCalibrationBundle();
  }

  try {
    const [calRes, skillsRes] = await Promise.all([
      env.TT_CALIBRATION_URL ? fetch(env.TT_CALIBRATION_URL) : Promise.resolve(null),
      env.TT_SKILLS_URL ? fetch(env.TT_SKILLS_URL) : Promise.resolve(null),
    ]);
    const rawCal = calRes && calRes.ok ? await calRes.json() : null;
    const rawSkills = skillsRes && skillsRes.ok ? ((await skillsRes.json()) as RawSkillRecord[]) : null;
    if (rawCal === null && rawSkills === null) {
      return cachedCalibration?.bundle ?? emptyCalibrationBundle();
    }
    const bundle = buildCompactCalibrationBundle(
      rawCal as Parameters<typeof buildCompactCalibrationBundle>[0],
      rawSkills,
    );
    cachedCalibration = { fetchedAt: now, bundle };
    ttTeamMemo.clear();
    await env.ROSTER_KV.put(TT_CAL_CACHE_KEY, JSON.stringify(bundle), {
      expirationTtl: TT_CAL_TTL_SECONDS,
    });
    return bundle;
  } catch {
    return cachedCalibration?.bundle ?? emptyCalibrationBundle();
  }
}

function numParam(url: URL, key: string): number | undefined {
  const raw = url.searchParams.get(key);
  if (!raw) return undefined;
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function parseLocksParam(raw: string | null): TtLockSpec[] {
  if (!raw) return [];
  const out: TtLockSpec[] = [];
  for (const part of raw.split(",")) {
    const [trackRaw, idRaw, styleRaw] = part.trim().split(":");
    const track = trackRaw?.toLowerCase() as TtTrack;
    const veteranId = Number(idRaw);
    if (!TT_TRACKS.includes(track) || !Number.isFinite(veteranId)) continue;
    const style = styleRaw?.toLowerCase() as TtStyle | undefined;
    out.push({
      track,
      veteranId,
      style: style && TT_STYLES.includes(style) ? style : undefined,
    });
  }
  return out;
}

function parseExcludeParam(raw: string | null): number[] {
  if (!raw) return [];
  return raw
    .split(",")
    .map((s) => Number(s.trim()))
    .filter((n) => Number.isFinite(n));
}

function parseCustomSlotsParam(raw: string | null): Partial<Record<TtTrack, CustomSlotInput[]>> {
  const out: Partial<Record<TtTrack, CustomSlotInput[]>> = {};
  if (!raw) return out;
  for (const part of raw.split(",")) {
    const [trackRaw, idRaw, styleRaw, aceRaw] = part.trim().split(":");
    const track = trackRaw?.toLowerCase() as TtTrack;
    const veteranId = Number(idRaw);
    const style = styleRaw?.toLowerCase() as TtStyle;
    if (!TT_TRACKS.includes(track) || !Number.isFinite(veteranId) || !TT_STYLES.includes(style)) continue;
    const arr = out[track] ?? [];
    arr.push({ veteranId, style, isAce: aceRaw === "ace" || aceRaw === "1" || aceRaw === "true" });
    out[track] = arr;
  }
  return out;
}

function buildTeamTrialsUiUrl(params: {
  uiBaseUrl?: string;
  dataUrl: string;
  mode: TtMode;
  statsWeight: TtStatsWeight;
  supportBonusPct: number;
  oppMargin: number;
  allowDupStyle: boolean;
  lockParam?: string | null;
}): string {
  const base = params.uiBaseUrl ?? "https://pant4321.github.io/uma-legacy/";
  const u = new URL(base);
  u.searchParams.set("tab", "tt");
  u.searchParams.set("data", params.dataUrl);
  if (params.mode !== "expected") u.searchParams.set("mode", params.mode);
  if (params.statsWeight !== "balanced") u.searchParams.set("statsWeight", params.statsWeight);
  if (params.supportBonusPct !== 25) u.searchParams.set("supportBonus", String(params.supportBonusPct));
  if (params.oppMargin !== 5000) u.searchParams.set("oppMargin", String(params.oppMargin));
  if (!params.allowDupStyle) u.searchParams.set("allowDupStyle", "false");
  if (params.lockParam) u.searchParams.set("lock", params.lockParam);
  return u.toString();
}

function serializeTeamResult(res: TtTeamResult, updatedAt?: string, uiUrl?: string) {
  const tracks: Record<string, unknown> = {};
  for (const t of TT_TRACKS) {
    const tr = res.tracks[t];
    tracks[t] = {
      track: t,
      trackBaseScore: Math.round(tr.trackBaseScore),
      trackRating: tr.trackRating,
      distinctStyles: tr.distinctStyles,
      runners: tr.runners.map((r) => ({
        rankScore: r.veteran.rankScore,
        id: r.veteran.id,
        charaId: r.veteran.charaId,
        name: r.veteran.name,
        title: r.veteran.title,
        style: r.style,
        isAce: r.isAce,
        locked: Boolean(r.locked),
        aptitudes: { surface: r.surfaceApt, distance: r.distanceApt, style: r.styleApt },
        stats: {
          speed: r.veteran.speed,
          stamina: r.veteran.stamina,
          power: r.veteran.power,
          guts: r.veteran.guts,
          wit: r.veteran.wit,
          staminaSurvivalPct: Math.round(r.staminaSurvivalRate * 100),
          maxSurvivedDistance: r.maxSurvivedDistance,
          avgRequiredStamina: r.avgRequiredStamina,
          lowStamina: r.lowStamina,
        },
        skillEv: Math.round(r.skillEv),
        placementEv: Math.round(r.placementEv),
        activeGoldCount: r.activeGoldCount,
        deadSkillCount: r.deadSkillCount,
        unknownSkillCount: r.unknownSkillCount,
        unknownSkillNames: r.unknownSkillNames,
        skills: r.skills.map((sk) => ({
          id: sk.id,
          name: sk.name,
          kind: sk.kind,
          effectiveRate: Math.round(sk.effectiveRate * 1000) / 1000,
          expectedPoints: Math.round(sk.expectedPoints),
          status: sk.status,
          ...(sk.note ? { note: sk.note } : {}),
        })),
      })),
      alternatives: tr.alternatives.slice(0, 8).map((a) => ({
        rankScore: a.veteran.rankScore,
        id: a.veteran.id,
        name: a.veteran.name,
        title: a.veteran.title,
        style: a.style,
        skillEv: Math.round(a.skillEv),
        activeGoldCount: a.activeGoldCount,
      })),
    };
  }

  return {
    updatedAt: updatedAt ?? null,
    ...(uiUrl ? { uiUrl } : {}),
    mode: res.mode,
    statsWeight: res.statsWeight,
    supportBonusPct: res.supportBonusPct,
    oppMargin: res.oppMargin,
    calibrationDate: res.calibrationDate,
    estimatedMatchScore: res.estimatedMatchScore,
    totalBaseScore: res.totalBaseScore,
    totalRating: res.totalRating,
    avgRating: res.avgRating,
    runnerCount: res.runnerCount,
    opponentBonusPct: res.opponentBonusPct,
    totalMultiplier: res.totalMultiplier,
    distinctStyleCount: res.distinctStyleCount,
    totalUnknownSkills: res.totalUnknownSkills,
    unknownSkillNames: res.unknownSkillNames,
    warnings: res.warnings,
    tracks,
  };
}

function formatTeamTrialsText(res: TtTeamResult, updatedAt?: string, uiUrl?: string): string {
  const lines = [
    `Updated: ${updatedAt ?? "unknown"} | Calibration: ${res.calibrationDate?.slice(0, 10) ?? "fallback"} | Mode: ${res.mode} (${res.statsWeight})`,
    `Est. Match Score: ${res.estimatedMatchScore.toLocaleString()} | Base: ${res.totalBaseScore.toLocaleString()} | Rating: ${res.totalRating.toLocaleString()} (avg ${res.avgRating.toLocaleString()} over ${res.runnerCount}) | Opp Bonus: +${res.opponentBonusPct}% (${res.totalMultiplier}x) | Styles: ${res.distinctStyleCount}/15`,
  ];
  if (uiUrl) lines.push(`UI: ${uiUrl}`);
  if (res.warnings.length > 0) {
    lines.push(`Warnings: ${res.warnings.join(" | ")}`);
  }
  if (res.totalUnknownSkills > 0) {
    lines.push(`Uncalibrated skills (${res.totalUnknownSkills}): ${res.unknownSkillNames.join(", ")}`);
  }
  lines.push("");

  for (const t of TT_TRACKS) {
    const tr = res.tracks[t];
    lines.push(`=== ${TT_TRACK_LABELS[t].toUpperCase()} (Rating ${tr.trackRating.toLocaleString()}, ${tr.distinctStyles}/3 styles) ===`);
    for (const r of tr.runners) {
      const v = r.veteran;
      const flags = [
        r.isAce ? "ACE" : "",
        r.lowStamina ? `LOW_STA(${Math.round(r.staminaSurvivalRate * 100)}% <=${r.maxSurvivedDistance}m)` : "",
        r.unknownSkillCount > 0 ? `EST(${r.unknownSkillCount})` : "",
      ].filter(Boolean);
      lines.push(
        `  [${v.rankScore}] ${v.name} [${v.title}] (ID ${v.id}) | ${TT_STYLE_LABELS[r.style]}(${r.styleApt}) | ${r.activeGoldCount}G | SkEV ${Math.round(r.skillEv)} | Spd ${v.speed} Sta ${v.stamina} Pow ${v.power} Wit ${v.wit}${flags.length ? ` | ${flags.join(", ")}` : ""}`,
      );
    }
  }
  return lines.join("\n");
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

async function requireAuthorizedBody(
  request: Request,
  env: Env,
): Promise<{ ok: true; bodyText: string } | { ok: false; response: Response }> {
  if (!env.WRITE_TOKEN) {
    return { ok: false, response: jsonResponse({ error: "Server WRITE_TOKEN is not configured." }, 503) };
  }
  const authorized = await verifyBearerToken(request.headers.get("Authorization"), env.WRITE_TOKEN);
  if (!authorized) {
    return { ok: false, response: jsonResponse({ error: "Unauthorized" }, 401) };
  }
  const contentLength = Number(request.headers.get("Content-Length") ?? "0");
  if (contentLength > MAX_UPLOAD_BYTES) {
    return { ok: false, response: jsonResponse({ error: "Payload exceeds 15 MB limit." }, 413) };
  }
  const bodyText = await request.text();
  if (new TextEncoder().encode(bodyText).byteLength > MAX_UPLOAD_BYTES) {
    return { ok: false, response: jsonResponse({ error: "Payload exceeds 15 MB limit." }, 413) };
  }
  return { ok: true, bodyText };
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: READ_CORS_HEADERS });
    }

    const url = new URL(request.url);

    if (request.method === "PUT" && url.pathname === "/veterans") {
      const auth = await requireAuthorizedBody(request, env);
      if (!auth.ok) return auth.response;
      try {
        const veterans = compactVeteransForSync(parseRosterText(auth.bodyText));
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
        ttTeamMemo.clear();
        return jsonResponse({ ok: true, updatedAt, count: veterans.length });
      } catch (err) {
        const message = err instanceof ParseError ? err.message : "Invalid roster payload.";
        return jsonResponse({ error: message }, 400);
      }
    }

    if (request.method === "PUT" && url.pathname === "/tt-calibration") {
      const auth = await requireAuthorizedBody(request, env);
      if (!auth.ok) return auth.response;
      try {
        const parsed = JSON.parse(auth.bodyText) as CalibrationBundle;
        if (!parsed || typeof parsed !== "object" || !parsed.skills || !parsed.skillMeta) {
          return jsonResponse({ error: "Invalid CalibrationBundle payload." }, 400);
        }
        const bundle: CalibrationBundle = {
          generatedAt: parsed.generatedAt ?? new Date().toISOString(),
          skills: parsed.skills,
          skillMeta: parsed.skillMeta,
        };
        await env.ROSTER_KV.put(TT_CAL_CACHE_KEY, JSON.stringify(bundle));
        cachedCalibration = { fetchedAt: Date.now(), bundle };
        ttTeamMemo.clear();
        return jsonResponse({
          ok: true,
          generatedAt: bundle.generatedAt,
          skillsCount: Object.keys(bundle.skills).length,
          skillMetaCount: Object.keys(bundle.skillMeta).length,
        });
      } catch {
        return jsonResponse({ error: "Calibration payload is not valid JSON." }, 400);
      }
    }

    if (url.pathname === "/tt-calibration" && request.method === "GET") {
      const refresh = url.searchParams.get("refresh") === "1";
      const bundle = await loadCalibrationBundle(env, refresh);
      return jsonResponse(bundle, 200, { "Cache-Control": "public, max-age=3600" });
    }

    if (url.pathname === "/tt-score" && (request.method === "POST" || request.method === "GET")) {
      const stored = await loadStoredRoster(env.ROSTER_KV);
      if (!stored || !Array.isArray(stored.veterans) || stored.veterans.length === 0) {
        return jsonResponse({ error: "No roster uploaded yet." }, 404);
      }
      const calibration = await loadCalibrationBundle(env);
      let slots: Partial<Record<TtTrack, CustomSlotInput[]>> = {};
      let mode = (url.searchParams.get("mode") as TtMode | null) ?? "expected";
      let statsWeight = (url.searchParams.get("statsWeight") as TtStatsWeight | null) ?? "balanced";
      let supportBonusPct = numParam(url, "supportBonus") ?? 25;
      let oppMargin = numParam(url, "oppMargin") ?? 5000;

      if (request.method === "POST") {
        try {
          const body = (await request.json()) as {
            slots?: Partial<Record<TtTrack, CustomSlotInput[]>>;
            mode?: TtMode;
            statsWeight?: TtStatsWeight;
            supportBonusPct?: number;
            oppMargin?: number;
          };
          slots = body.slots ?? {};
          if (body.mode) mode = body.mode;
          if (body.statsWeight) statsWeight = body.statsWeight;
          if (typeof body.supportBonusPct === "number") supportBonusPct = body.supportBonusPct;
          if (typeof body.oppMargin === "number") oppMargin = body.oppMargin;
        } catch {
          return jsonResponse({ error: "Invalid JSON body for /tt-score." }, 400);
        }
      } else {
        slots = parseCustomSlotsParam(url.searchParams.get("slots"));
      }

      const res = scoreCustomTeamTrials(stored.veterans, calibration, slots, {
        mode,
        statsWeight,
        supportBonusPct,
        oppMargin,
      });
      if (url.searchParams.get("format") === "text") {
        return textResponse(formatTeamTrialsText(res, stored.updatedAt));
      }
      return jsonResponse(serializeTeamResult(res, stored.updatedAt));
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
        endpoints: ["/veterans", "/query", "/pairs", "/tt-calibration", "/tt-team", "/tt-score"],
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

    if (url.pathname === "/tt-team") {
      const calibration = await loadCalibrationBundle(env);
      const modeParam = url.searchParams.get("mode") as TtMode | null;
      const statsParam = url.searchParams.get("statsWeight") as TtStatsWeight | null;
      const mode: TtMode =
        modeParam && ["expected", "ceiling", "skills_only"].includes(modeParam) ? modeParam : "expected";
      const statsWeight: TtStatsWeight =
        statsParam && ["balanced", "skills_only"].includes(statsParam) ? statsParam : "balanced";
      const supportBonusPct = numParam(url, "supportBonus") ?? 25;
      const oppMargin = numParam(url, "oppMargin") ?? 5000;
      const allowDupStyle = url.searchParams.get("allowDupStyle") !== "false";
      const lockRaw = url.searchParams.get("lock");
      const excludeRaw = url.searchParams.get("exclude");

      const memoKey = JSON.stringify([
        stored.updatedAt ?? "",
        calibration.generatedAt ?? "",
        mode,
        statsWeight,
        supportBonusPct,
        oppMargin,
        allowDupStyle,
        lockRaw ?? "",
        excludeRaw ?? "",
      ]);

      let res = ttTeamMemo.get(memoKey);
      if (!res) {
        res = optimizeTeamTrials(stored.veterans, calibration, {
          mode,
          statsWeight,
          supportBonusPct,
          oppMargin,
          allowDupStyle,
          locks: parseLocksParam(lockRaw),
          excludeVeteranIds: parseExcludeParam(excludeRaw),
        });
        if (ttTeamMemo.size >= TT_MEMO_MAX) {
          const oldest = ttTeamMemo.keys().next().value;
          if (oldest !== undefined) ttTeamMemo.delete(oldest);
        }
        ttTeamMemo.set(memoKey, res);
      }

      const uiUrl = buildTeamTrialsUiUrl({
        uiBaseUrl: env.UI_BASE_URL,
        dataUrl,
        mode,
        statsWeight,
        supportBonusPct,
        oppMargin,
        allowDupStyle,
        lockParam: lockRaw,
      });

      if (url.searchParams.get("format") === "text") {
        return textResponse(formatTeamTrialsText(res, stored.updatedAt, uiUrl));
      }
      return jsonResponse(serializeTeamResult(res, stored.updatedAt, uiUrl));
    }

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
