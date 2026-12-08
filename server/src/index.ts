import { serve } from "@hono/node-server";
import path from "node:path";
import { createServerApp } from "./app";
import { generateRandomToken } from "./auth";
import { CalibrationService } from "./calibration";
import { UmaDatabase } from "./db";

const port = Number(process.env.PORT || "3100");
const host = process.env.HOST || "0.0.0.0";
const dbPath = process.env.UMA_DB_PATH || path.resolve(process.cwd(), "data/uma.db");
const primaryHandle = (process.env.PRIMARY_HANDLE || "pant").toLowerCase();
const primaryEmail = process.env.PRIMARY_EMAIL || undefined;
const writeToken = process.env.WRITE_TOKEN || undefined;
const jwtSecret = process.env.JWT_SECRET || writeToken || generateRandomToken(32);
const googleClientId = process.env.GOOGLE_CLIENT_ID || undefined;
const uiBaseUrl = process.env.UI_BASE_URL || undefined;
const publicOrigin = process.env.PUBLIC_ORIGIN || undefined;
const simApiUrl = process.env.SIM_API_URL?.trim() || undefined;

const db = new UmaDatabase(dbPath);
db.ensurePrimaryUser(primaryHandle, primaryEmail);

const calibration = new CalibrationService(db, {
  calUrl: process.env.TT_CALIBRATION_URL,
  skillsUrl: process.env.TT_SKILLS_URL,
});
calibration.startBackgroundRefresh();

const app = createServerApp(db, calibration, {
  primaryHandle,
  primaryEmail,
  writeToken,
  jwtSecret,
  googleClientId,
  uiBaseUrl,
  publicOrigin,
  simApiUrl,
});

const server = serve({ fetch: app.fetch, port, hostname: host }, (info) => {
  console.log(`[uma-legacy-server] listening on http://${host}:${info.port} (primary=${primaryHandle})`);
});

function shutdown() {
  calibration.stop();
  server.close(() => {
    db.close();
    process.exit(0);
  });
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
