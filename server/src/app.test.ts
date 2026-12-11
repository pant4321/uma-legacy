import http from "node:http";
import { describe, expect, it } from "vitest";
import sample from "../../src/data/sample-roster.json";
import { createServerApp } from "./app";
import { CalibrationService } from "./calibration";
import { UmaDatabase } from "./db";

function setupTestServer(opts?: { simApiUrl?: string }) {
  const db = new UmaDatabase(":memory:");
  db.ensurePrimaryUser("pant", "pantplays@gmail.com");
  const calibration = new CalibrationService(db);
  const app = createServerApp(db, calibration, {
    primaryHandle: "pant",
    primaryEmail: "pantplays@gmail.com",
    writeToken: "test-write-secret",
    jwtSecret: "test-jwt-secret-must-be-32-bytes-long!!",
    googleClientId: "test-google-client-id",
    publicOrigin: "https://uma.draftedge.website",
    simApiUrl: opts?.simApiUrl,
    verifyGoogleToken: async (cred) => {
      if (cred === "primary-token") {
        return {
          sub: "google-sub-1",
          email: "pantplays@gmail.com",
          emailVerified: true,
          name: "Pant",
        };
      }
      if (cred === "friend-token") {
        return {
          sub: "google-sub-2",
          email: "friend@example.com",
          emailVerified: true,
          name: "Trainer Bob",
        };
      }
      throw new Error("Invalid token");
    },
  });
  return { db, app };
}

describe("uma-legacy Oracle server", () => {
  it("protects writes with WRITE_TOKEN and serves primary aliases + multi-user routes", async () => {
    const { db, app } = setupTestServer();
    try {
      const unauth = await app.request("/veterans", { method: "PUT", body: "[]" });
      expect(unauth.status).toBe(401);

      const upload = await app.request("/veterans", {
        method: "PUT",
        headers: {
          Authorization: "Bearer test-write-secret",
          "Content-Type": "application/json",
        },
        body: JSON.stringify(sample),
      });
      expect(upload.status).toBe(200);
      const upJson = (await upload.json()) as { count: number; handle: string };
      expect(upJson.count).toBe(2);
      expect(upJson.handle).toBe("pant");

      const qRes = await app.request("/query?uql=Stamina+%3E%3D+1&target=Narita+Taishin");
      expect(qRes.status).toBe(200);
      const qJson = (await qRes.json()) as { totalMatches: number; uiUrl: string };
      expect(qJson.totalMatches).toBeGreaterThanOrEqual(1);
      expect(qJson.uiUrl).toContain("https://pant4321.github.io/uma-legacy/");
      expect(qJson.uiUrl).toContain("https%3A%2F%2Fuma.draftedge.website%2Fveterans");

      const ttRes = await app.request("/u/pant/tt-team");
      expect(ttRes.status).toBe(200);
      const ttJson = (await ttRes.json()) as { uiUrl: string; tracks: Record<string, unknown> };
      expect(ttJson.uiUrl).toContain("https%3A%2F%2Fuma.draftedge.website%2Fu%2Fpant%2Fveterans");
      expect(ttJson.tracks).toHaveProperty("mile");

      const scoreRes = await app.request("/u/pant/tt-score", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          slots: { medium: [{ veteranId: 1, style: "pace", isAce: true }] },
        }),
      });
      expect(scoreRes.status).toBe(200);
      const scoreJson = (await scoreRes.json()) as { runnerCount: number };
      expect(scoreJson.runnerCount).toBe(1);
    } finally {
      db.close();
    }
  });

  it("supports Google OAuth linking, separate multi-user rosters, handle updates, and personal write tokens", async () => {
    const { db, app } = setupTestServer();
    try {
      // Seed primary roster first
      await app.request("/veterans", {
        method: "PUT",
        headers: { Authorization: "Bearer test-write-secret" },
        body: JSON.stringify(sample),
      });

      // Primary user signs in with verified PRIMARY_EMAIL -> links to existing 'pant' handle & roster
      const primaryAuth = await app.request("/auth/google", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ credential: "primary-token" }),
      });
      expect(primaryAuth.status).toBe(200);
      const primaryData = (await primaryAuth.json()) as {
        user: { handle: string };
        roster: { count: number };
        dataUrl: string;
        uiUrl: string;
      };
      expect(primaryData.user.handle).toBe("pant");
      expect(primaryData.roster.count).toBe(2);
      expect(primaryData.dataUrl).toBe("https://uma.draftedge.website/u/pant/veterans");
      expect(primaryData.uiUrl).toContain("%2Fu%2Fpant%2Fveterans");

      // Second user signs in -> gets isolated handle & empty roster
      const friendAuth = await app.request("/auth/google", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ credential: "friend-token" }),
      });
      expect(friendAuth.status).toBe(200);
      const friendData = (await friendAuth.json()) as {
        sessionToken: string;
        user: { handle: string };
        roster: null;
      };
      expect(friendData.user.handle).toBe("trainer-bob");
      expect(friendData.roster).toBeNull();

      // Friend renames handle and rotates personal CLI write token
      const rename = await app.request("/me", {
        method: "PATCH",
        headers: {
          Authorization: `Bearer ${friendData.sessionToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ handle: "bobby" }),
      });
      expect(rename.status).toBe(200);

      const tokRes = await app.request("/me/token", {
        method: "POST",
        headers: { Authorization: `Bearer ${friendData.sessionToken}` },
      });
      const tokJson = (await tokRes.json()) as { writeToken: string };
      expect(tokJson.writeToken.length).toBeGreaterThan(20);

      // Friend uploads via personal CLI write token
      const upFriend = await app.request("/me/veterans", {
        method: "PUT",
        headers: {
          Authorization: `Bearer ${tokJson.writeToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(sample),
      });
      expect(upFriend.status).toBe(200);

      const readFriend = await app.request("/u/bobby/veterans");
      expect(readFriend.status).toBe(200);
    } finally {
      db.close();
    }
  });

  it("serves stateless Streamable HTTP MCP on /mcp and /u/:handle/mcp", async () => {
    const { db, app } = setupTestServer();
    try {
      const up = await app.request("/veterans", {
        method: "PUT",
        headers: {
          Authorization: "Bearer test-write-secret",
          "Content-Type": "application/json",
        },
        body: JSON.stringify(sample),
      });
      expect(up.status).toBe(200);

      // 1. Initialize handshake (even with narrow Accept header)
      const initRes = await app.request("/u/pant/mcp", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: {
            protocolVersion: "2025-03-26",
            capabilities: {},
            clientInfo: { name: "vitest-mcp", version: "1.0.0" },
          },
        }),
      });
      expect(initRes.status).toBe(200);
      const initJson = (await initRes.json()) as {
        result: { serverInfo: { name: string } };
      };
      expect(initJson.result.serverInfo.name).toBe("uma-legacy (pant)");

      // 2. List tools
      const listRes = await app.request("/u/pant/mcp", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 2,
          method: "tools/list",
        }),
      });
      expect(listRes.status).toBe(200);
      const listJson = (await listRes.json()) as {
        result: { tools: Array<{ name: string }> };
      };
      expect(listJson.result.tools.map((t) => t.name)).toEqual([
        "get_roster_status",
        "query_veterans",
        "find_best_pairs",
        "optimize_team_trials",
        "score_team_trials",
        "tt_sim_optimize",
        "tt_sim_score",
      ]);

      // 3. Call query_veterans via /mcp primary alias
      const queryRes = await app.request("/mcp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 3,
          method: "tools/call",
          params: {
            name: "query_veterans",
            arguments: { limit: 3 },
          },
        }),
      });
      expect(queryRes.status).toBe(200);
      const queryJson = (await queryRes.json()) as {
        result: { content: Array<{ text: string }> };
      };
      const queryPayload = JSON.parse(queryJson.result.content[0].text) as {
        uiUrl: string;
        results: unknown[];
      };
      expect(queryPayload.uiUrl).toContain("%2Fu%2Fpant%2Fveterans");
      expect(queryPayload.results.length).toBeGreaterThan(0);

      // 4. Call optimize_team_trials
      const ttRes = await app.request("/u/pant/mcp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 4,
          method: "tools/call",
          params: {
            name: "optimize_team_trials",
            arguments: { mode: "expected" },
          },
        }),
      });
      expect(ttRes.status).toBe(200);
      const ttJson = (await ttRes.json()) as {
        result: { content: Array<{ text: string }> };
      };
      const ttPayload = JSON.parse(ttJson.result.content[0].text) as {
        uiUrl: string;
        tracks: Record<string, unknown>;
      };
      expect(ttPayload.uiUrl).toContain("tab=tt");
      expect(ttPayload.uiUrl).toContain("%2Fu%2Fpant%2Fveterans");
      expect(Object.keys(ttPayload.tracks).length).toBeGreaterThan(0);

      // 5. Fallback when engine=sim requested with SIM_API_URL unset
      const fallbackRes = await app.request("/tt-team?engine=sim");
      expect(fallbackRes.status).toBe(200);
      const fallbackJson = (await fallbackRes.json()) as { warnings: string[] };
      expect(fallbackJson.warnings.some((w) => w.includes("SIM_API_URL unset"))).toBe(true);
    } finally {
      db.close();
    }
  });

  it("forwards ?engine=sim and tt_sim_* MCP tools to configured SIM_API_URL", async () => {
    const fakeSim = {
      matchesSimulated: 50,
      supportBonusPct: 0,
      oppMargin: 5000,
      mood: 4,
      totalRating: 300000,
      avgRating: 20000,
      opponentBonusPct: 156.4,
      meanScore: 950000,
      p90Score: 1010000,
      maxScore: 1030000,
      distinctStyles: 12,
      warnings: [],
      tracks: {
        sprint: {
          track: "sprint",
          trackRating: 60000,
          distinctStyles: 3,
          avgBaseScore: 65000,
          avgSkillPts: 30000,
          winPct: 62.0,
          trioPct: 14.0,
          top5AllPct: 52.0,
          runners: [
            {
              rankScore: 21000,
              id: 1,
              charaId: 1001,
              name: "Special Week",
              title: "Special Dreamer",
              style: "pace",
              isAce: true,
              avgSkillPts: 11000,
              avgIndivPts: 19500,
              avgFinish: 2.1,
              top3Pct: 78.0,
              rushPct: 6.0,
            },
          ],
        },
      },
    };

    let simOptimizeHits = 0;
    let simScoreHits = 0;
    const simServer = http.createServer((req, res) => {
      if (req.method === "POST" && req.url === "/tt-optimize") {
        simOptimizeHits++;
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(fakeSim));
        return;
      }
      if (req.method === "POST" && req.url === "/tt-score") {
        simScoreHits++;
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(fakeSim));
        return;
      }
      res.writeHead(404).end();
    });
    await new Promise<void>((resolve) => simServer.listen(0, "127.0.0.1", resolve));
    const port = (simServer.address() as { port: number }).port;
    const { db, app } = setupTestServer({ simApiUrl: `http://127.0.0.1:${port}` });

    try {
      await app.request("/veterans", {
        method: "PUT",
        headers: { Authorization: "Bearer test-write-secret", "Content-Type": "application/json" },
        body: JSON.stringify(sample),
      });

      const simHttp = await app.request("/u/pant/tt-team?engine=sim&mood=5");
      expect(simHttp.status).toBe(200);
      const simHttpJson = (await simHttp.json()) as { engine: string; meanScore: number; uiUrl: string };
      expect(simHttpJson.engine).toBe("sim");
      expect(simHttpJson.meanScore).toBe(950000);
      expect(simHttpJson.uiUrl).toContain("tab=tt");

      // Repeated identical /u/pant/tt-team?engine=sim calls hit the memo cache
      const simHttpRepeat = await app.request("/u/pant/tt-team?engine=sim&mood=5");
      expect(simHttpRepeat.status).toBe(200);
      expect(simOptimizeHits).toBe(1);

      const simText = await app.request("/tt-team?engine=sim&format=text");
      expect(simText.status).toBe(200);
      expect(await simText.text()).toContain("Mean Score: 950,000");
      expect(simOptimizeHits).toBe(2);

      const simScoreHttp = await app.request("/u/pant/tt-score", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ engine: "sim", slots: { sprint: [{ veteranId: 1, style: "pace" }] } }),
      });
      expect(simScoreHttp.status).toBe(200);
      expect(((await simScoreHttp.json()) as { engine: string }).engine).toBe("sim");

      // Repeated /u/pant/tt-score?engine=sim call hits the memo cache
      const simScoreRepeat = await app.request("/u/pant/tt-score", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ engine: "sim", slots: { sprint: [{ veteranId: 1, style: "pace", isAce: false }] } }),
      });
      expect(simScoreRepeat.status).toBe(200);
      expect(simScoreHits).toBe(1);

      // Re-uploading roster invalidates sim memo caches
      await app.request("/veterans", {
        method: "PUT",
        headers: { Authorization: "Bearer test-write-secret", "Content-Type": "application/json" },
        body: JSON.stringify(sample),
      });
      await app.request("/u/pant/tt-team?engine=sim&mood=5");
      expect(simOptimizeHits).toBe(3);

      const mcpSim = await app.request("/u/pant/mcp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 9,
          method: "tools/call",
          params: { name: "tt_sim_optimize", arguments: { mode: "ceiling", mood: 5 } },
        }),
      });
      expect(mcpSim.status).toBe(200);
      const mcpJson = (await mcpSim.json()) as { result: { content: Array<{ text: string }> } };
      const parsed = JSON.parse(mcpJson.result.content[0].text) as { meanScore: number; p90Score: number };
      expect(parsed.p90Score).toBe(1010000);

      const mcpScore = await app.request("/mcp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 10,
          method: "tools/call",
          params: {
            name: "tt_sim_score",
            arguments: { slots: { sprint: [{ veteranId: 1, style: "pace" }] }, matches: 20 },
          },
        }),
      });
      expect(mcpScore.status).toBe(200);
    } finally {
      db.close();
      simServer.close();
    }
  });
});
