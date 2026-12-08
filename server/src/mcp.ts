import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import type { Context } from "hono";
import { z } from "zod";
import {
  buildUmaLegacyUrl,
  parseRosterText,
  runPairQuery,
  runVeteranQuery,
} from "../../src/lib/queryApi";
import {
  optimizeTeamTrials,
  scoreCustomTeamTrials,
  type CustomSlotInput,
  type TtTrack,
} from "../../src/lib/teamTrials";
import { buildTeamTrialsUiUrl, serializeTeamResult } from "../../src/lib/ttApi";
import { callSimOptimize, callSimScore, compactVeteransForSim } from "../../src/lib/ttSim";
import type { SortKey, Veteran } from "../../src/types";
import type { CalibrationService } from "./calibration";
import type { UmaDatabase, UserRow } from "./db";

const READ_ONLY_ANNOTATIONS = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
} as const;

const TRACK_ENUM = z.enum(["sprint", "mile", "medium", "long", "dirt"]);
const STYLE_ENUM = z.enum(["front", "pace", "late", "end"]);
const MODE_ENUM = z.enum(["expected", "ceiling", "skills_only"]);
const STATS_WEIGHT_ENUM = z.enum(["balanced", "skills_only"]);
const SORT_ENUM = z.enum([
  "priorityScore",
  "affinity",
  "rankScore",
  "newest",
  "oldest",
  "whiteCount",
  "whiteParentCount",
  "g1",
  "speed",
  "stamina",
  "power",
  "guts",
  "wit",
]);

function textResult(data: unknown) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }],
  };
}

function errorResult(message: string) {
  return {
    isError: true,
    content: [{ type: "text" as const, text: message }],
  };
}

function createUserMcpServer(deps: {
  user: UserRow;
  dataUrl: string;
  uiBaseUrl: string;
  simApiUrl?: string;
  db: UmaDatabase;
  calibration: CalibrationService;
}): McpServer {
  const { user, dataUrl, uiBaseUrl, simApiUrl, db, calibration } = deps;
  const server = new McpServer({
    name: `uma-legacy (${user.handle})`,
    version: "1.0.0",
  });

  server.registerTool(
    "get_roster_status",
    {
      title: "Get Roster Status",
      description:
        "Check how many Umamusume veterans are currently synced for this trainer, when it was updated, the Team Trials calibration date, and the shareable uma-legacy URL.",
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async () => {
      const meta = db.getRosterMeta(user.id);
      const cal = calibration.getBundle();
      return textResult({
        handle: user.handle,
        count: meta?.count ?? 0,
        updatedAt: meta?.updatedAt ?? null,
        calibrationDate: cal.generatedAt,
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
      });
    },
  );

  server.registerTool(
    "query_veterans",
    {
      title: "Query Veterans (UQL)",
      description:
        "Search and rank owned Umamusume veterans using uma-legacy UQL syntax. Spark totals evaluate TREE_SLOTS (self + parent1 + parent2; great-grandparents do NOT roll). Use main.<Factor> for stars on the veteran herself (up to 3). Always set target to the trainee (or next intermediate parent when searching for a grandparent) so affinity and self-pairing are computed accurately. Include the returned uiUrl link in your answer.",
      inputSchema: {
        uql: z
          .string()
          .optional()
          .describe(
            "UQL query string, e.g. \"target = Narita Taishin and (Power + Stamina) >= 8 and (Medium >= 2 or End Closer >= 2) and affinity >= 40 and optional white in (Straightaway Spurt, Medium Corners ○, priority = 0) sort by score\"",
          ),
        target: z
          .string()
          .optional()
          .describe("Trainee or intermediate parent name/ID for affinity & self-exclusion."),
        limit: z.number().int().min(1).max(50).optional().describe("Max results (default 15, max 50)."),
        minAffinity: z.number().min(0).optional().describe("Minimum affinity score filter."),
        sort: SORT_ENUM.optional().describe("Sort key (defaults to priorityScore when uql is provided)."),
        q: z.string().optional().describe("Optional substring filter (name, skill, spark, parent)."),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async (args) => {
      const stored = db.loadRoster(user.id);
      if (!stored || stored.veterans.length === 0) {
        return errorResult("No veterans roster uploaded yet for this trainer.");
      }
      const res = runVeteranQuery(stored.veterans, {
        uql: args.uql,
        target: args.target,
        limit: args.limit,
        minAffinity: args.minAffinity,
        sort: args.sort as SortKey | undefined,
        q: args.q,
      });
      const uiUrl = buildUmaLegacyUrl({
        uiBaseUrl,
        dataUrl,
        uql: args.uql,
        target: args.target,
        q: args.q,
      });
      return textResult({ updatedAt: stored.updatedAt ?? null, uiUrl, ...res });
    },
  );

  server.registerTool(
    "find_best_pairs",
    {
      title: "Find Best 2-Parent Pairs",
      description:
        "Find and rank the best 2-parent veteran pairs from this trainer's roster for a target trainee, including combined affinity grade/score, blue/pink summaries, and white spark inheritance odds. Include the returned uiUrl link in your answer.",
      inputSchema: {
        target: z.string().min(1).describe("Target trainee character name or ID, e.g. 'Oguri Cap'."),
        uql: z.string().optional().describe("Optional UQL filter & priority rules to apply to candidate parents."),
        limit: z.number().int().min(1).max(30).optional().describe("Max pairs to return (default 10, max 30)."),
        minAffinity: z.number().min(0).optional().describe("Minimum pair affinity total."),
        fixedPartnerId: z.number().int().optional().describe("Optional veteran ID to lock as one parent in every pair."),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async (args) => {
      const stored = db.loadRoster(user.id);
      if (!stored || stored.veterans.length === 0) {
        return errorResult("No veterans roster uploaded yet for this trainer.");
      }
      const res = runPairQuery(stored.veterans, {
        target: args.target,
        uql: args.uql,
        limit: args.limit,
        minAffinity: args.minAffinity,
        fixedPartnerId: args.fixedPartnerId,
      });
      const uiUrl = buildUmaLegacyUrl({
        uiBaseUrl,
        dataUrl,
        uql: args.uql,
        target: args.target,
      });
      return textResult({ updatedAt: stored.updatedAt ?? null, uiUrl, ...res });
    },
  );

  server.registerTool(
    "optimize_team_trials",
    {
      title: "Optimize Team Trials Lineup",
      description:
        "Optimize the full 15-Uma Team Trials roster across Sprint, Mile, Medium, Long, and Dirt using calibrated skill activation rates, stamina course-pool survival, and opponent rating multiplier. Include the returned uiUrl link in your answer.",
      inputSchema: {
        mode: MODE_ENUM.optional().describe("expected (default), ceiling (high-roll), or skills_only."),
        statsWeight: STATS_WEIGHT_ENUM.optional().describe("balanced (default) or skills_only."),
        supportBonusPct: z.number().min(0).max(100).optional().describe("Support Card Bonus % (default 25)."),
        oppMargin: z.number().min(0).max(50000).optional().describe("Opponent score margin assumption (default 5000)."),
        allowDupStyle: z
          .boolean()
          .optional()
          .describe("Set false to strictly enforce 3 distinct running styles per track (default true)."),
        locks: z
          .array(
            z.object({
              track: TRACK_ENUM,
              veteranId: z.number().int(),
              style: STYLE_ENUM.optional(),
            }),
          )
          .optional()
          .describe("Optional runners locked to specific tracks/styles."),
        excludeVeteranIds: z
          .array(z.number().int())
          .optional()
          .describe("Optional veteran IDs to exclude."),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async (args) => {
      const stored = db.loadRoster(user.id);
      if (!stored || stored.veterans.length === 0) {
        return errorResult("No veterans roster uploaded yet for this trainer.");
      }
      const mode = args.mode ?? "expected";
      const statsWeight = args.statsWeight ?? "balanced";
      const supportBonusPct = args.supportBonusPct ?? 0;
      const oppMargin = args.oppMargin ?? 5000;
      const allowDupStyle = args.allowDupStyle ?? true;

      const res = optimizeTeamTrials(stored.veterans, calibration.getBundle(), {
        mode,
        statsWeight,
        supportBonusPct,
        oppMargin,
        allowDupStyle,
        locks: args.locks,
        excludeVeteranIds: args.excludeVeteranIds,
      });

      const lockParam = args.locks?.length
        ? args.locks
            .map((l) => `${l.track}:${l.veteranId}${l.style ? `:${l.style}` : ""}`)
            .join(",")
        : undefined;

      const uiUrl = buildTeamTrialsUiUrl({
        uiBaseUrl,
        dataUrl,
        mode,
        statsWeight,
        supportBonusPct,
        oppMargin,
        allowDupStyle,
        lockParam,
      });

      return textResult(serializeTeamResult(res, stored.updatedAt, uiUrl));
    },
  );

  server.registerTool(
    "score_team_trials",
    {
      title: "Score Custom Team Trials Lineup",
      description:
        "Score a custom or partial Team Trials lineup (to compare specific veterans/styles on the exact same scale as optimize_team_trials).",
      inputSchema: {
        slots: z.object({
          sprint: z
            .array(z.object({ veteranId: z.number().int(), style: STYLE_ENUM, isAce: z.boolean().optional() }))
            .optional(),
          mile: z
            .array(z.object({ veteranId: z.number().int(), style: STYLE_ENUM, isAce: z.boolean().optional() }))
            .optional(),
          medium: z
            .array(z.object({ veteranId: z.number().int(), style: STYLE_ENUM, isAce: z.boolean().optional() }))
            .optional(),
          long: z
            .array(z.object({ veteranId: z.number().int(), style: STYLE_ENUM, isAce: z.boolean().optional() }))
            .optional(),
          dirt: z
            .array(z.object({ veteranId: z.number().int(), style: STYLE_ENUM, isAce: z.boolean().optional() }))
            .optional(),
        }),
        mode: MODE_ENUM.optional(),
        statsWeight: STATS_WEIGHT_ENUM.optional(),
        supportBonusPct: z.number().min(0).max(100).optional(),
        oppMargin: z.number().min(0).max(50000).optional(),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async (args) => {
      const stored = db.loadRoster(user.id);
      if (!stored || stored.veterans.length === 0) {
        return errorResult("No veterans roster uploaded yet for this trainer.");
      }
      const res = scoreCustomTeamTrials(
        stored.veterans,
        calibration.getBundle(),
        args.slots as Partial<Record<TtTrack, CustomSlotInput[]>>,
        {
          mode: args.mode ?? "expected",
          statsWeight: args.statsWeight ?? "balanced",
          supportBonusPct: args.supportBonusPct ?? 0,
          oppMargin: args.oppMargin ?? 5000,
        },
      );
      return textResult(serializeTeamResult(res, stored.updatedAt));
    },
  );

  async function resolveSimVeterans(args: {
    veteransUrl?: string;
    veterans?: unknown[];
  }): Promise<{ ok: true; veterans: Veteran[]; sourceUrl: string } | { ok: false; error: string }> {
    if (Array.isArray(args.veterans) && args.veterans.length > 0) {
      try {
        const parsed = parseRosterText(JSON.stringify(args.veterans));
        return { ok: true, veterans: parsed, sourceUrl: dataUrl };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : "Invalid veterans array." };
      }
    }
    if (args.veteransUrl) {
      let urlObj: URL;
      try {
        urlObj = new URL(args.veteransUrl);
      } catch {
        return { ok: false, error: "Invalid veteransUrl." };
      }
      if (urlObj.protocol !== "https:" && urlObj.protocol !== "http:") {
        return { ok: false, error: "veteransUrl must use http:// or https://." };
      }
      const res = await fetch(urlObj.toString());
      if (!res.ok) {
        return { ok: false, error: `Failed to fetch veteransUrl (${res.status}).` };
      }
      try {
        const parsed = parseRosterText(await res.text());
        return { ok: true, veterans: parsed, sourceUrl: urlObj.toString() };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : "Invalid remote roster payload." };
      }
    }
    const stored = db.loadRoster(user.id);
    if (!stored || stored.veterans.length === 0) {
      return { ok: false, error: "No veterans roster uploaded yet for this trainer." };
    }
    return { ok: true, veterans: stored.veterans, sourceUrl: dataUrl };
  }

  server.registerTool(
    "tt_sim_optimize",
    {
      title: "Simulate & Optimize Team Trials (Exact)",
      description:
        "Run frame-exact 12-runner Team Trials race simulation to optimize a 15-Uma lineup and return ranked per-Uma results (leading with rankScore), simulated Mean/P90/Max match scores, and per-track Win/Trio/Top-5 rates.",
      inputSchema: {
        veteransUrl: z.string().optional().describe("Optional URL returning exported trainer veterans JSON."),
        veterans: z.array(z.unknown()).optional().describe("Optional inline array of exported veteran objects."),
        mode: z.enum(["expected", "ceiling"]).optional().describe("expected (mean score, default) or ceiling (P90)."),
        supportBonusPct: z.number().min(0).max(100).optional().describe("Support Card Bonus % (default 0)."),
        oppMargin: z.number().min(0).max(50000).optional().describe("Opponent score margin assumption (default 5000)."),
        allowDupStyle: z.boolean().optional().describe("Allow duplicate running styles per track (default true)."),
        mood: z.union([z.literal(4), z.literal(5)]).optional().describe("Trainer mood: 4 = Good (default), 5 = Great/Parfait."),
        locks: z
          .array(
            z.object({
              track: TRACK_ENUM,
              veteranId: z.number().int(),
              style: STYLE_ENUM.optional(),
            }),
          )
          .optional()
          .describe("Optional runners locked to specific tracks/styles."),
        excludeVeteranIds: z.array(z.number().int()).optional().describe("Optional veteran IDs to exclude."),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async (args) => {
      if (!simApiUrl) {
        return errorResult("Frame-exact simulator is not configured on this server (SIM_API_URL unset).");
      }
      const resolved = await resolveSimVeterans(args);
      if (!resolved.ok) return errorResult(resolved.error);
      const mode = args.mode ?? "expected";
      const supportBonusPct = args.supportBonusPct ?? 0;
      const oppMargin = args.oppMargin ?? 5000;
      const allowDupStyle = args.allowDupStyle ?? true;
      const mood = args.mood ?? 4;

      try {
        const simRes = await callSimOptimize(simApiUrl, {
          veterans: compactVeteransForSim(resolved.veterans),
          mode,
          supportBonusPct,
          oppMargin,
          allowDupStyle,
          mood,
          locks: args.locks,
          excludeVeteranIds: args.excludeVeteranIds,
        });
        const lockParam = args.locks?.length
          ? args.locks.map((l) => `${l.track}:${l.veteranId}${l.style ? `:${l.style}` : ""}`).join(",")
          : undefined;
        const uiUrl = buildTeamTrialsUiUrl({
          uiBaseUrl,
          dataUrl: resolved.sourceUrl,
          mode,
          statsWeight: "balanced",
          supportBonusPct,
          oppMargin,
          allowDupStyle,
          lockParam,
        });
        return textResult({ uiUrl, ...simRes });
      } catch (err) {
        return errorResult(err instanceof Error ? err.message : "Frame-exact simulator request failed.");
      }
    },
  );

  server.registerTool(
    "tt_sim_score",
    {
      title: "Score Custom Team Trials Lineup (Exact)",
      description:
        "Run frame-exact 12-runner Team Trials race simulation across a custom or partial 15-Uma slot lineup and return Mean/P90/Max scores and per-runner stats.",
      inputSchema: {
        veteransUrl: z.string().optional().describe("Optional URL returning exported trainer veterans JSON."),
        veterans: z.array(z.unknown()).optional().describe("Optional inline array of exported veteran objects."),
        slots: z.object({
          sprint: z
            .array(z.object({ veteranId: z.number().int(), style: STYLE_ENUM, isAce: z.boolean().optional() }))
            .optional(),
          mile: z
            .array(z.object({ veteranId: z.number().int(), style: STYLE_ENUM, isAce: z.boolean().optional() }))
            .optional(),
          medium: z
            .array(z.object({ veteranId: z.number().int(), style: STYLE_ENUM, isAce: z.boolean().optional() }))
            .optional(),
          long: z
            .array(z.object({ veteranId: z.number().int(), style: STYLE_ENUM, isAce: z.boolean().optional() }))
            .optional(),
          dirt: z
            .array(z.object({ veteranId: z.number().int(), style: STYLE_ENUM, isAce: z.boolean().optional() }))
            .optional(),
        }),
        matches: z.number().int().min(5).max(200).optional().describe("Number of simulated TT matches (5..200)."),
        supportBonusPct: z.number().min(0).max(100).optional().describe("Support Card Bonus % (default 0)."),
        oppMargin: z.number().min(0).max(50000).optional().describe("Opponent score margin assumption (default 5000)."),
        mood: z.union([z.literal(4), z.literal(5)]).optional().describe("Trainer mood: 4 = Good (default), 5 = Great/Parfait."),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async (args) => {
      if (!simApiUrl) {
        return errorResult("Frame-exact simulator is not configured on this server (SIM_API_URL unset).");
      }
      const resolved = await resolveSimVeterans(args);
      if (!resolved.ok) return errorResult(resolved.error);
      try {
        const simRes = await callSimScore(simApiUrl, {
          veterans: compactVeteransForSim(resolved.veterans),
          slots: args.slots as Partial<Record<TtTrack, CustomSlotInput[]>>,
          matches: args.matches,
          supportBonusPct: args.supportBonusPct ?? 0,
          oppMargin: args.oppMargin ?? 5000,
          mood: args.mood ?? 4,
        });
        return textResult(simRes);
      } catch (err) {
        return errorResult(err instanceof Error ? err.message : "Frame-exact simulator request failed.");
      }
    },
  );

  return server;
}

export async function handleMcpRequest(
  c: Context,
  deps: {
    user: UserRow;
    dataUrl: string;
    uiBaseUrl: string;
    simApiUrl?: string;
    db: UmaDatabase;
    calibration: CalibrationService;
  },
): Promise<Response> {
  const mcpServer = createUserMcpServer(deps);
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });

  await mcpServer.connect(transport);

  try {
    let req = c.req.raw;
    let parsedBody: unknown;
    if (req.method === "POST") {
      try {
        parsedBody = await c.req.json();
      } catch {
        return c.json(
          {
            jsonrpc: "2.0",
            error: { code: -32700, message: "Parse error: invalid JSON body" },
            id: null,
          },
          400,
        );
      }
      // Normalize Accept header for clients that omit text/event-stream when calling stateless JSON-RPC
      const accept = req.headers.get("accept") ?? "";
      if (!accept.includes("application/json") || !accept.includes("text/event-stream")) {
        const headers = new Headers(req.headers);
        headers.set("accept", "application/json, text/event-stream");
        req = new Request(req.url, { method: req.method, headers });
      }
    }

    return await transport.handleRequest(req, parsedBody !== undefined ? { parsedBody } : undefined);
  } finally {
    await mcpServer.close();
  }
}
