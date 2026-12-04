import {
  buildCompactCalibrationBundle,
  emptyCalibrationBundle,
  type CalibrationBundle,
  type RawSkillRecord,
} from "../../src/lib/teamTrials";
import type { UmaDatabase } from "./db";

const DEFAULT_CAL_URL =
  "https://raw.githubusercontent.com/daftuyda/UmaTools/main/public/assets/team-trials-calibration.json";
const DEFAULT_SKILLS_URL =
  "https://raw.githubusercontent.com/daftuyda/UmaTools/main/public/assets/skills_all.json";

const META_CAL_BUNDLE = "tt:calibration:v1";
const META_CAL_ETAG = "tt:calibration:etag";
const META_SKILLS_ETAG = "tt:skills:etag";
const META_LAST_CHECK = "tt:calibration:last_check";
const CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;

async function fetchConditional<T>(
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
    throw new Error(`HTTP ${res.status} fetching ${url}`);
  }
  return {
    status: "updated",
    etag: res.headers.get("etag") ?? undefined,
    data: (await res.json()) as T,
  };
}

export class CalibrationService {
  private cached: CalibrationBundle | null = null;
  private refreshing: Promise<CalibrationBundle> | null = null;
  private timer: NodeJS.Timeout | null = null;
  private readonly db: UmaDatabase;
  private readonly calUrl: string;
  private readonly skillsUrl: string;

  constructor(db: UmaDatabase, opts?: { calUrl?: string; skillsUrl?: string }) {
    this.db = db;
    this.calUrl = opts?.calUrl || DEFAULT_CAL_URL;
    this.skillsUrl = opts?.skillsUrl || DEFAULT_SKILLS_URL;
  }

  getBundle(): CalibrationBundle {
    if (this.cached) return this.cached;
    const stored = this.db.getMeta(META_CAL_BUNDLE);
    if (stored) {
      try {
        this.cached = JSON.parse(stored) as CalibrationBundle;
        return this.cached;
      } catch {
        // ignore corrupt cache and fall back
      }
    }
    return emptyCalibrationBundle();
  }

  setBundle(bundle: CalibrationBundle): void {
    this.cached = bundle;
    this.db.setMeta(META_CAL_BUNDLE, JSON.stringify(bundle));
    this.db.setMeta(META_LAST_CHECK, String(Date.now()));
  }

  async refreshIfNeeded(force = false): Promise<CalibrationBundle> {
    if (this.refreshing) return this.refreshing;

    const lastCheck = Number(this.db.getMeta(META_LAST_CHECK) ?? "0");
    if (!force && this.getBundle().generatedAt && Date.now() - lastCheck < CHECK_INTERVAL_MS) {
      return this.getBundle();
    }

    this.refreshing = (async () => {
      try {
        const prevCalEtag = this.db.getMeta(META_CAL_ETAG) ?? undefined;
        const prevSkillsEtag = this.db.getMeta(META_SKILLS_ETAG) ?? undefined;
        const [calRes, skRes] = await Promise.all([
          fetchConditional<Parameters<typeof buildCompactCalibrationBundle>[0]>(
            this.calUrl,
            prevCalEtag,
            force,
          ),
          fetchConditional<RawSkillRecord[]>(this.skillsUrl, prevSkillsEtag, force),
        ]);

        this.db.setMeta(META_LAST_CHECK, String(Date.now()));

        if (!force && calRes.status === "unchanged" && skRes.status === "unchanged") {
          return this.getBundle();
        }

        const rawCal =
          calRes.status === "updated"
            ? calRes.data!
            : (
                await fetchConditional<Parameters<typeof buildCompactCalibrationBundle>[0]>(
                  this.calUrl,
                  undefined,
                  true,
                )
              ).data!;
        const rawSkills =
          skRes.status === "updated"
            ? skRes.data!
            : (await fetchConditional<RawSkillRecord[]>(this.skillsUrl, undefined, true)).data!;

        const bundle = buildCompactCalibrationBundle(rawCal, rawSkills);
        this.setBundle(bundle);
        if (calRes.etag) this.db.setMeta(META_CAL_ETAG, calRes.etag);
        if (skRes.etag) this.db.setMeta(META_SKILLS_ETAG, skRes.etag);
        return bundle;
      } catch (err) {
        console.warn("[calibration] Refresh failed:", err instanceof Error ? err.message : String(err));
        return this.getBundle();
      } finally {
        this.refreshing = null;
      }
    })();

    return this.refreshing;
  }

  startBackgroundRefresh(): void {
    void this.refreshIfNeeded(false);
    if (this.timer) clearInterval(this.timer);
    this.timer = setInterval(() => {
      void this.refreshIfNeeded(false);
    }, CHECK_INTERVAL_MS);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }
}
