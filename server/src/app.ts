import { Hono, type Context } from "hono";
import { cors } from "hono/cors";
import { ParseError } from "../../src/lib/parseDump";
import {
  buildUmaLegacyUrl,
  DEFAULT_UI_BASE_URL,
  parseRosterText,
  runPairQuery,
  runVeteranQuery,
} from "../../src/lib/queryApi";
import {
  optimizeTeamTrials,
  scoreCustomTeamTrials,
  type CalibrationBundle,
  type CustomSlotInput,
  type TtMode,
  type TtStatsWeight,
  type TtTeamResult,
  type TtTrack,
} from "../../src/lib/teamTrials";
import {
  buildTeamTrialsUiUrl,
  formatPairsText,
  formatQueryText,
  formatTeamTrialsText,
  parseCustomSlotsParam,
  parseExcludeParam,
  parseLocksParam,
  serializeTeamResult,
} from "../../src/lib/ttApi";
import {
  callSimOptimize,
  callSimScore,
  compactVeteransForSim,
  formatTeamSimText,
  type SimMood,
  type TeamSimResponse,
} from "../../src/lib/ttSim";
import type { SortKey } from "../../src/types";
import {
  constantTimeTokenEqual,
  extractBearerToken,
  generateRandomToken,
  issueSessionToken,
  sha256Hex,
  verifyGoogleIdToken,
  verifySessionToken,
} from "./auth";
import type { CalibrationService } from "./calibration";
import type { UmaDatabase, UserRow } from "./db";
import { handleMcpRequest } from "./mcp";

const MAX_UPLOAD_BYTES = 15 * 1024 * 1024;
const TT_MEMO_MAX = 64;

export type ServerConfig = {
  primaryHandle: string;
  primaryEmail?: string;
  writeToken?: string;
  jwtSecret: string;
  googleClientId?: string;
  uiBaseUrl?: string;
  publicOrigin?: string;
  simApiUrl?: string;
  verifyGoogleToken?: (idToken: string, clientId: string) => ReturnType<typeof verifyGoogleIdToken>;
};

function numParam(raw: string | undefined): number | undefined {
  if (!raw) return undefined;
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function resolveOrigin(c: Context, publicOrigin?: string): string {
  if (publicOrigin) return publicOrigin.replace(/\/+$/, "");
  const proto = c.req.header("x-forwarded-proto") || new URL(c.req.url).protocol.replace(":", "");
  const host = c.req.header("x-forwarded-host") || c.req.header("host") || new URL(c.req.url).host;
  return `${proto}://${host}`;
}

async function memoGetOrCompute<T>(
  cache: Map<string, T>,
  inflight: Map<string, Promise<T>>,
  key: string,
  compute: () => Promise<T>,
): Promise<T> {
  const hit = cache.get(key);
  if (hit !== undefined) return hit;
  const pending = inflight.get(key);
  if (pending) return pending;
  const promise = compute()
    .then((res) => {
      if (cache.size >= TT_MEMO_MAX) {
        const oldest = cache.keys().next().value;
        if (oldest !== undefined) cache.delete(oldest);
      }
      cache.set(key, res);
      return res;
    })
    .finally(() => {
      inflight.delete(key);
    });
  inflight.set(key, promise);
  return promise;
}

export function createServerApp(
  db: UmaDatabase,
  calibration: CalibrationService,
  config: ServerConfig,
) {
  const app = new Hono();
  const ttMemo = new Map<string, TtTeamResult>();
  const ttSimTeamMemo = new Map<string, TeamSimResponse>();
  const ttSimTeamInflight = new Map<string, Promise<TeamSimResponse>>();
  const ttSimScoreMemo = new Map<string, TeamSimResponse>();
  const ttSimScoreInflight = new Map<string, Promise<TeamSimResponse>>();
  const uiBaseUrl = config.uiBaseUrl || DEFAULT_UI_BASE_URL;
  const primaryHandle = config.primaryHandle.toLowerCase();
  const verifyGoogle = config.verifyGoogleToken ?? verifyGoogleIdToken;

  app.use(
    "*",
    cors({
      origin: "*",
      allowMethods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
      allowHeaders: ["Content-Type", "Authorization", "Accept", "Mcp-Session-Id", "Mcp-Protocol-Version"],
      exposeHeaders: ["Mcp-Session-Id"],
      maxAge: 86400,
    }),
  );

  async function resolveAuthUser(c: Context): Promise<{ user: UserRow; viaWriteToken: boolean } | null> {
    const token = extractBearerToken(c.req.header("Authorization"));
    if (!token) return null;

    if (config.writeToken && constantTimeTokenEqual(token, config.writeToken)) {
      const primary = db.ensurePrimaryUser(primaryHandle, config.primaryEmail);
      return { user: primary, viaWriteToken: true };
    }

    const tokenHash = sha256Hex(token);
    const byWrite = db.getUserByWriteTokenHash(tokenHash);
    if (byWrite) return { user: byWrite, viaWriteToken: true };

    const uid = await verifySessionToken(token, config.jwtSecret);
    if (uid !== null) {
      const user = db.getUserById(uid);
      if (user) return { user, viaWriteToken: false };
    }
    return null;
  }

  async function readBoundedBody(c: Context): Promise<{ ok: true; text: string } | { ok: false; res: Response }> {
    const cl = Number(c.req.header("Content-Length") ?? "0");
    if (cl > MAX_UPLOAD_BYTES) {
      return { ok: false, res: c.json({ error: "Payload exceeds 15 MB limit." }, 413) };
    }
    const text = await c.req.text();
    if (Buffer.byteLength(text, "utf8") > MAX_UPLOAD_BYTES) {
      return { ok: false, res: c.json({ error: "Payload exceeds 15 MB limit." }, 413) };
    }
    return { ok: true, text };
  }

  function buildShareUrls(origin: string, handle: string) {
    const base = `${origin}/u/${encodeURIComponent(handle)}`;
    const dataUrl = `${base}/veterans`;
    return {
      handle,
      dataUrl,
      uiUrl: buildUmaLegacyUrl({ uiBaseUrl, dataUrl }),
      ttUiUrl: buildTeamTrialsUiUrl({
        uiBaseUrl,
        dataUrl,
        mode: "expected",
        statsWeight: "balanced",
        supportBonusPct: 0,
        oppMargin: 5000,
        allowDupStyle: true,
      }),
      apiBase: base,
      mcpUrl: `${base}/mcp`,
    };
  }

  function handleQueryForUser(c: Context, user: UserRow, dataUrl: string) {
    const stored = db.loadRoster(user.id);
    if (!stored || stored.veterans.length === 0) {
      return c.json({ error: "No roster uploaded yet." }, 404);
    }
    const uql = c.req.query("uql") ?? undefined;
    const target = c.req.query("target") ?? undefined;
    const q = c.req.query("q") ?? undefined;
    const sort = (c.req.query("sort") as SortKey | undefined) ?? undefined;
    const res = runVeteranQuery(stored.veterans, {
      uql,
      target,
      q,
      sort,
      limit: numParam(c.req.query("limit")),
      minAffinity: numParam(c.req.query("minAffinity")),
    });
    const uiUrl = buildUmaLegacyUrl({ uiBaseUrl, dataUrl, uql, target, q });
    if (c.req.query("format") === "text") {
      return c.text(formatQueryText(uiUrl, res, stored.updatedAt));
    }
    return c.json({ updatedAt: stored.updatedAt ?? null, uiUrl, ...res });
  }

  function handlePairsForUser(c: Context, user: UserRow, dataUrl: string) {
    const stored = db.loadRoster(user.id);
    if (!stored || stored.veterans.length === 0) {
      return c.json({ error: "No roster uploaded yet." }, 404);
    }
    const target = c.req.query("target") ?? "";
    if (!target.trim()) {
      return c.json({ error: "Query parameter 'target' is required for /pairs." }, 400);
    }
    const uql = c.req.query("uql") ?? undefined;
    const res = runPairQuery(stored.veterans, {
      target,
      uql,
      limit: numParam(c.req.query("limit")),
      minAffinity: numParam(c.req.query("minAffinity")),
      fixedPartnerId: numParam(c.req.query("fixedPartnerId")),
    });
    const uiUrl = buildUmaLegacyUrl({ uiBaseUrl, dataUrl, uql, target });
    if (c.req.query("format") === "text") {
      return c.text(formatPairsText(uiUrl, res, stored.updatedAt));
    }
    return c.json({ updatedAt: stored.updatedAt ?? null, uiUrl, ...res });
  }

  async function handleTtTeamForUser(c: Context, user: UserRow, dataUrl: string) {
    const stored = db.loadRoster(user.id);
    if (!stored || stored.veterans.length === 0) {
      return c.json({ error: "No roster uploaded yet." }, 404);
    }
    const bundle = calibration.getBundle();
    const engine = c.req.query("engine") === "sim" ? "sim" : "heuristic";
    const modeParam = c.req.query("mode") as TtMode | undefined;
    const statsParam = c.req.query("statsWeight") as TtStatsWeight | undefined;
    const mode: TtMode =
      modeParam && ["expected", "ceiling", "skills_only"].includes(modeParam) ? modeParam : "expected";
    const statsWeight: TtStatsWeight =
      statsParam && ["balanced", "skills_only"].includes(statsParam) ? statsParam : "balanced";
    const supportBonusPct = numParam(c.req.query("supportBonus")) ?? 0;
    const oppMargin = numParam(c.req.query("oppMargin")) ?? 5000;
    const allowDupStyle = c.req.query("allowDupStyle") !== "false";
    const mood: SimMood = numParam(c.req.query("mood")) === 5 ? 5 : 4;
    const lockRaw = c.req.query("lock") ?? null;
    const excludeRaw = c.req.query("exclude") ?? null;

    const uiUrl = buildTeamTrialsUiUrl({
      uiBaseUrl,
      dataUrl,
      mode,
      statsWeight,
      supportBonusPct,
      oppMargin,
      allowDupStyle,
      lockParam: lockRaw,
    });

    let extraWarning: string | null = null;
    if (engine === "sim") {
      if (!config.simApiUrl) {
        extraWarning = "Frame-exact simulator not configured (SIM_API_URL unset); using heuristic optimizer.";
      } else {
        const simApiUrl = config.simApiUrl;
        const simMode = mode === "ceiling" ? "ceiling" : "expected";
        const locks = parseLocksParam(lockRaw);
        const excludeVeteranIds = parseExcludeParam(excludeRaw);
        const simMemoKey = JSON.stringify([
          user.id,
          stored.updatedAt ?? "",
          simMode,
          supportBonusPct,
          oppMargin,
          allowDupStyle,
          mood,
          locks,
          excludeVeteranIds,
        ]);
        try {
          const simRes = await memoGetOrCompute(ttSimTeamMemo, ttSimTeamInflight, simMemoKey, () =>
            callSimOptimize(simApiUrl, {
              veterans: compactVeteransForSim(stored.veterans),
              mode: simMode,
              supportBonusPct,
              oppMargin,
              allowDupStyle,
              mood,
              locks,
              excludeVeteranIds,
            }),
          );
          if (c.req.query("format") === "text") {
            return c.text(formatTeamSimText(simRes, stored.updatedAt, uiUrl));
          }
          return c.json({
            engine: "sim",
            updatedAt: stored.updatedAt ?? null,
            uiUrl,
            ...simRes,
          });
        } catch (err) {
          const msg = err instanceof Error ? err.message : "unknown error";
          extraWarning = `Simulator unavailable (${msg}); fell back to heuristic optimizer.`;
        }
      }
    }

    const memoKey = JSON.stringify([
      user.id,
      stored.updatedAt ?? "",
      bundle.generatedAt ?? "",
      mode,
      statsWeight,
      supportBonusPct,
      oppMargin,
      allowDupStyle,
      lockRaw ?? "",
      excludeRaw ?? "",
    ]);

    let res = ttMemo.get(memoKey);
    if (!res) {
      res = optimizeTeamTrials(stored.veterans, bundle, {
        mode,
        statsWeight,
        supportBonusPct,
        oppMargin,
        allowDupStyle,
        locks: parseLocksParam(lockRaw),
        excludeVeteranIds: parseExcludeParam(excludeRaw),
      });
      if (ttMemo.size >= TT_MEMO_MAX) {
        const oldest = ttMemo.keys().next().value;
        if (oldest !== undefined) ttMemo.delete(oldest);
      }
      ttMemo.set(memoKey, res);
    }

    const outRes = extraWarning ? { ...res, warnings: [extraWarning, ...res.warnings] } : res;
    if (c.req.query("format") === "text") {
      return c.text(formatTeamTrialsText(outRes, stored.updatedAt, uiUrl));
    }
    return c.json(serializeTeamResult(outRes, stored.updatedAt, uiUrl));
  }

  async function handleTtScoreForUser(c: Context, user: UserRow) {
    const stored = db.loadRoster(user.id);
    if (!stored || stored.veterans.length === 0) {
      return c.json({ error: "No roster uploaded yet." }, 404);
    }
    const bundle = calibration.getBundle();
    let slots: Partial<Record<TtTrack, CustomSlotInput[]>> = {};
    let mode = (c.req.query("mode") as TtMode | undefined) ?? "expected";
    let statsWeight = (c.req.query("statsWeight") as TtStatsWeight | undefined) ?? "balanced";
    let supportBonusPct = numParam(c.req.query("supportBonus")) ?? 0;
    let oppMargin = numParam(c.req.query("oppMargin")) ?? 5000;
    let engine = c.req.query("engine") === "sim" ? "sim" : "heuristic";
    let mood: SimMood = numParam(c.req.query("mood")) === 5 ? 5 : 4;
    let matches = numParam(c.req.query("matches"));

    if (c.req.method === "POST") {
      try {
        const body = (await c.req.json()) as {
          slots?: Partial<Record<TtTrack, CustomSlotInput[]>>;
          mode?: TtMode;
          statsWeight?: TtStatsWeight;
          supportBonusPct?: number;
          oppMargin?: number;
          engine?: "heuristic" | "sim";
          mood?: number;
          matches?: number;
        };
        slots = body.slots ?? {};
        if (body.mode) mode = body.mode;
        if (body.statsWeight) statsWeight = body.statsWeight;
        if (typeof body.supportBonusPct === "number") supportBonusPct = body.supportBonusPct;
        if (typeof body.oppMargin === "number") oppMargin = body.oppMargin;
        if (body.engine === "sim") engine = "sim";
        if (body.mood === 5) mood = 5;
        if (typeof body.matches === "number") matches = body.matches;
      } catch {
        return c.json({ error: "Invalid JSON body for /tt-score." }, 400);
      }
    } else {
      slots = parseCustomSlotsParam(c.req.query("slots"));
    }

    let extraWarning: string | null = null;
    if (engine === "sim") {
      if (!config.simApiUrl) {
        extraWarning = "Frame-exact simulator not configured (SIM_API_URL unset); using heuristic scorer.";
      } else {
        const simApiUrl = config.simApiUrl;
        const canonicalSlots = (["sprint", "mile", "medium", "long", "dirt"] as const).map((tr) => [
          tr,
          (slots[tr] ?? []).map((s) => ({
            veteranId: s.veteranId,
            style: s.style,
            isAce: Boolean(s.isAce),
          })),
        ]);
        const scoreMemoKey = JSON.stringify([
          user.id,
          stored.updatedAt ?? "",
          canonicalSlots,
          matches ?? null,
          supportBonusPct,
          oppMargin,
          mood,
        ]);
        try {
          const simRes = await memoGetOrCompute(ttSimScoreMemo, ttSimScoreInflight, scoreMemoKey, () =>
            callSimScore(simApiUrl, {
              veterans: compactVeteransForSim(stored.veterans),
              slots,
              matches,
              supportBonusPct,
              oppMargin,
              mood,
            }),
          );
          if (c.req.query("format") === "text") {
            return c.text(formatTeamSimText(simRes, stored.updatedAt));
          }
          return c.json({
            engine: "sim",
            updatedAt: stored.updatedAt ?? null,
            ...simRes,
          });
        } catch (err) {
          const msg = err instanceof Error ? err.message : "unknown error";
          extraWarning = `Simulator unavailable (${msg}); fell back to heuristic scorer.`;
        }
      }
    }

    const res = scoreCustomTeamTrials(stored.veterans, bundle, slots, {
      mode,
      statsWeight,
      supportBonusPct,
      oppMargin,
    });
    const outRes = extraWarning ? { ...res, warnings: [extraWarning, ...res.warnings] } : res;
    if (c.req.query("format") === "text") {
      return c.text(formatTeamTrialsText(outRes, stored.updatedAt));
    }
    return c.json(serializeTeamResult(outRes, stored.updatedAt));
  }

  async function handleUploadForUser(c: Context, user: UserRow) {
    const body = await readBoundedBody(c);
    if (!body.ok) return body.res;
    try {
      const veterans = parseRosterText(body.text);
      const saved = db.saveRoster(user.id, veterans);
      ttMemo.clear();
      ttSimTeamMemo.clear();
      ttSimScoreMemo.clear();
      const origin = resolveOrigin(c, config.publicOrigin);
      return c.json({
        ok: true,
        updatedAt: saved.updatedAt,
        count: saved.count,
        ...buildShareUrls(origin, user.handle),
      });
    } catch (err) {
      const message = err instanceof ParseError ? err.message : "Invalid roster payload.";
      return c.json({ error: message }, 400);
    }
  }

  app.get("/", (c) => c.redirect("/health"));

  app.get("/health", (c) => {
    const primary = db.getUserByHandle(primaryHandle);
    const meta = primary ? db.getRosterMeta(primary.id) : null;
    const cal = calibration.getBundle();
    return c.json({
      ok: true,
      hasRoster: Boolean(meta?.count),
      updatedAt: meta?.updatedAt ?? null,
      count: meta?.count ?? 0,
      calibrationDate: cal.generatedAt,
      googleOAuthEnabled: Boolean(config.googleClientId),
      endpoints: [
        "/veterans",
        "/query",
        "/pairs",
        "/tt-calibration",
        "/tt-team",
        "/tt-score",
        "/mcp",
        "/u/:handle/veterans",
        "/u/:handle/mcp",
        "/auth/google",
        "/me",
      ],
    });
  });

  // Auth & account endpoints
  app.get("/auth/config", (c) => {
    return c.json({
      googleEnabled: Boolean(config.googleClientId),
      googleClientId: config.googleClientId ?? null,
    });
  });

  app.post("/auth/google", async (c) => {
    if (!config.googleClientId) {
      return c.json({ error: "Google OAuth is not configured on this server yet." }, 503);
    }
    try {
      const body = (await c.req.json()) as { credential?: string };
      if (!body?.credential) {
        return c.json({ error: "Missing Google credential token." }, 400);
      }
      const profile = await verifyGoogle(body.credential, config.googleClientId);
      const user = db.upsertGoogleUser(profile, primaryHandle, config.primaryEmail);
      const sessionToken = await issueSessionToken(user.id, config.jwtSecret);
      const meta = db.getRosterMeta(user.id);
      const origin = resolveOrigin(c, config.publicOrigin);
      return c.json({
        sessionToken,
        user: {
          id: user.id,
          handle: user.handle,
          email: user.email,
          name: user.name,
          hasWriteToken: Boolean(user.write_token_hash),
        },
        roster: meta,
        ...buildShareUrls(origin, user.handle),
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : "Google authentication failed.";
      return c.json({ error: message }, 401);
    }
  });

  app.get("/me", async (c) => {
    const auth = await resolveAuthUser(c);
    if (!auth) return c.json({ error: "Unauthorized" }, 401);
    const meta = db.getRosterMeta(auth.user.id);
    const origin = resolveOrigin(c, config.publicOrigin);
    return c.json({
      user: {
        id: auth.user.id,
        handle: auth.user.handle,
        email: auth.user.email,
        name: auth.user.name,
        hasWriteToken: Boolean(auth.user.write_token_hash),
      },
      roster: meta,
      ...buildShareUrls(origin, auth.user.handle),
    });
  });

  app.patch("/me", async (c) => {
    const auth = await resolveAuthUser(c);
    if (!auth) return c.json({ error: "Unauthorized" }, 401);
    try {
      const body = (await c.req.json()) as { handle?: string };
      const updated = db.updateUserHandle(auth.user.id, body.handle ?? "");
      if (!updated.ok) return c.json({ error: updated.error }, 400);
      const origin = resolveOrigin(c, config.publicOrigin);
      return c.json({
        user: {
          id: updated.user.id,
          handle: updated.user.handle,
          email: updated.user.email,
          name: updated.user.name,
          hasWriteToken: Boolean(updated.user.write_token_hash),
        },
        ...buildShareUrls(origin, updated.user.handle),
      });
    } catch {
      return c.json({ error: "Invalid JSON body." }, 400);
    }
  });

  app.post("/me/token", async (c) => {
    const auth = await resolveAuthUser(c);
    if (!auth) return c.json({ error: "Unauthorized" }, 401);
    const writeToken = generateRandomToken(32);
    db.setWriteTokenHash(auth.user.id, sha256Hex(writeToken));
    return c.json({ ok: true, writeToken });
  });

  app.put("/me/veterans", async (c) => {
    const auth = await resolveAuthUser(c);
    if (!auth) return c.json({ error: "Unauthorized" }, 401);
    return handleUploadForUser(c, auth.user);
  });

  // Backward-compatible primary write endpoints
  app.put("/veterans", async (c) => {
    const auth = await resolveAuthUser(c);
    if (!auth) return c.json({ error: "Unauthorized" }, 401);
    return handleUploadForUser(c, auth.user);
  });

  app.get("/tt-calibration", async (c) => {
    const refresh = c.req.query("refresh") === "1";
    const bundle = refresh ? await calibration.refreshIfNeeded(true) : calibration.getBundle();
    return c.json(bundle);
  });

  app.put("/tt-calibration", async (c) => {
    const token = extractBearerToken(c.req.header("Authorization"));
    if (!config.writeToken || !constantTimeTokenEqual(token ?? undefined, config.writeToken)) {
      return c.json({ error: "Unauthorized" }, 401);
    }
    const body = await readBoundedBody(c);
    if (!body.ok) return body.res;
    try {
      const parsed = JSON.parse(body.text) as CalibrationBundle;
      if (!parsed || typeof parsed !== "object" || !parsed.skills || !parsed.skillMeta) {
        return c.json({ error: "Invalid CalibrationBundle payload." }, 400);
      }
      const bundle: CalibrationBundle = {
        generatedAt: parsed.generatedAt ?? new Date().toISOString(),
        skills: parsed.skills,
        skillMeta: parsed.skillMeta,
      };
      calibration.setBundle(bundle);
      ttMemo.clear();
      return c.json({
        ok: true,
        generatedAt: bundle.generatedAt,
        skillsCount: Object.keys(bundle.skills).length,
        skillMetaCount: Object.keys(bundle.skillMeta).length,
      });
    } catch {
      return c.json({ error: "Calibration payload is not valid JSON." }, 400);
    }
  });

  // Multi-user public read routes
  function getUserOr404(c: Context): UserRow | Response {
    const handle = c.req.param("handle") ?? "";
    const user = db.getUserByHandle(handle);
    if (!user) return c.json({ error: `Unknown trainer handle '${handle}'.` }, 404);
    return user;
  }

  app.get("/u/:handle/veterans", (c) => {
    const u = getUserOr404(c);
    if (u instanceof Response) return u;
    const stored = db.loadRoster(u.id);
    if (!stored || stored.veterans.length === 0) {
      return c.json({ error: "No roster uploaded yet." }, 404);
    }
    c.header("Cache-Control", "no-store");
    return c.json(stored);
  });

  app.get("/u/:handle/query", (c) => {
    const u = getUserOr404(c);
    if (u instanceof Response) return u;
    const dataUrl = `${resolveOrigin(c, config.publicOrigin)}/u/${encodeURIComponent(u.handle)}/veterans`;
    return handleQueryForUser(c, u, dataUrl);
  });

  app.get("/u/:handle/pairs", (c) => {
    const u = getUserOr404(c);
    if (u instanceof Response) return u;
    const dataUrl = `${resolveOrigin(c, config.publicOrigin)}/u/${encodeURIComponent(u.handle)}/veterans`;
    return handlePairsForUser(c, u, dataUrl);
  });

  app.get("/u/:handle/tt-team", (c) => {
    const u = getUserOr404(c);
    if (u instanceof Response) return u;
    const dataUrl = `${resolveOrigin(c, config.publicOrigin)}/u/${encodeURIComponent(u.handle)}/veterans`;
    return handleTtTeamForUser(c, u, dataUrl);
  });

  app.on(["GET", "POST"], "/u/:handle/tt-score", (c) => {
    const u = getUserOr404(c);
    if (u instanceof Response) return u;
    return handleTtScoreForUser(c, u);
  });

  app.all("/u/:handle/mcp", (c) => {
    const u = getUserOr404(c);
    if (u instanceof Response) return u;
    const dataUrl = `${resolveOrigin(c, config.publicOrigin)}/u/${encodeURIComponent(u.handle)}/veterans`;
    return handleMcpRequest(c, { user: u, dataUrl, uiBaseUrl, simApiUrl: config.simApiUrl, db, calibration });
  });

  // Default single-user read aliases (pointing to PRIMARY_HANDLE)
  function getPrimaryOr404(c: Context): UserRow | Response {
    const user = db.getUserByHandle(primaryHandle);
    if (!user) return c.json({ error: "No roster uploaded yet." }, 404);
    return user;
  }

  app.get("/veterans", (c) => {
    const u = getPrimaryOr404(c);
    if (u instanceof Response) return u;
    const stored = db.loadRoster(u.id);
    if (!stored || stored.veterans.length === 0) {
      return c.json({ error: "No roster uploaded yet." }, 404);
    }
    c.header("Cache-Control", "no-store");
    return c.json(stored);
  });

  app.get("/query", (c) => {
    const u = getPrimaryOr404(c);
    if (u instanceof Response) return u;
    const dataUrl = `${resolveOrigin(c, config.publicOrigin)}/veterans`;
    return handleQueryForUser(c, u, dataUrl);
  });

  app.get("/pairs", (c) => {
    const u = getPrimaryOr404(c);
    if (u instanceof Response) return u;
    const dataUrl = `${resolveOrigin(c, config.publicOrigin)}/veterans`;
    return handlePairsForUser(c, u, dataUrl);
  });

  app.get("/tt-team", (c) => {
    const u = getPrimaryOr404(c);
    if (u instanceof Response) return u;
    const dataUrl = `${resolveOrigin(c, config.publicOrigin)}/veterans`;
    return handleTtTeamForUser(c, u, dataUrl);
  });

  app.on(["GET", "POST"], "/tt-score", (c) => {
    const u = getPrimaryOr404(c);
    if (u instanceof Response) return u;
    return handleTtScoreForUser(c, u);
  });

  app.all("/mcp", (c) => {
    const u = getPrimaryOr404(c);
    if (u instanceof Response) return u;
    const dataUrl = `${resolveOrigin(c, config.publicOrigin)}/u/${encodeURIComponent(u.handle)}/veterans`;
    return handleMcpRequest(c, { user: u, dataUrl, uiBaseUrl, simApiUrl: config.simApiUrl, db, calibration });
  });

  return app;
}
