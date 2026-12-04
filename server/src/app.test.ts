import { describe, expect, it } from "vitest";
import sample from "../../src/data/sample-roster.json";
import { createServerApp } from "./app";
import { CalibrationService } from "./calibration";
import { UmaDatabase } from "./db";

function setupTestServer() {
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
});
