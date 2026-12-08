import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CloudAccountBar, DEFAULT_CLOUD_API_ORIGIN } from "./components/CloudAccountBar";
import { FilterPanel } from "./components/FilterPanel";
import { HorseGrid } from "./components/HorseGrid";
import {
  parseInitialTtParams,
  TeamTrialsView,
  type TtCalibrationStatus,
  type TtUiConfig,
} from "./components/TeamTrialsView";
import { UploadPanel } from "./components/UploadPanel";
import { emptyFilter, enrichVeterans, evaluateRoster } from "./lib/filter";
import { ParseError } from "./lib/parseDump";
import { parseRosterText } from "./lib/queryApi";
import { clearRoster, loadRoster, saveRoster } from "./lib/storage";
import { emptyCalibrationBundle, type CalibrationBundle } from "./lib/teamTrials";
import {
  buildFilterFromUrlParams,
  clearSavedDataUrl,
  loadSavedDataUrl,
  parseAppUrlParams,
  sanitizeRemoteDataUrl,
  saveDataUrl,
} from "./lib/urlParams";
import { registerWindowApi } from "./lib/windowApi";
import type { FilterState, SparkFocus, Veteran } from "./types";
import styles from "./App.module.css";

type AppTab = "legacy" | "tt";

function initialTabFromUrl(): AppTab {
  const tab = new URLSearchParams(window.location.search).get("tab");
  return tab === "tt" || tab === "team-trials" ? "tt" : "legacy";
}

const DEFAULT_CALIBRATION_URL = `${DEFAULT_CLOUD_API_ORIGIN}/tt-calibration`;

function deriveCalibrationEndpoint(syncUrl: string | null): string {
  if (!syncUrl) return DEFAULT_CALIBRATION_URL;
  try {
    return `${new URL(syncUrl).origin}/tt-calibration`;
  } catch {
    return DEFAULT_CALIBRATION_URL;
  }
}

function deriveSimEndpoint(syncUrl: string | null): string | null {
  if (syncUrl) {
    try {
      return `${new URL(syncUrl).origin}/sim`;
    } catch {
      // fall through to env override
    }
  }
  const envSim = import.meta.env.VITE_SIM_API_URL?.trim();
  return envSim ? envSim.replace(/\/+$/, "") : null;
}

export default function App() {
  const initialUrlParams = useMemo(() => parseAppUrlParams(window.location.search), []);
  const [activeTab, setActiveTab] = useState<AppTab>(initialTabFromUrl);
  const [veterans, setVeterans] = useState<Veteran[] | null>(null);
  const [calibration, setCalibration] = useState<CalibrationBundle>(() => emptyCalibrationBundle());
  const [calStatus, setCalStatus] = useState<TtCalibrationStatus>("idle");
  const [ttConfig, setTtConfig] = useState<TtUiConfig>(() =>
    parseInitialTtParams(window.location.search),
  );
  const [filter, setFilter] = useState<FilterState>(() =>
    buildFilterFromUrlParams(initialUrlParams, emptyFilter()),
  );
  const [focus, setFocus] = useState<SparkFocus>("all");
  const [error, setError] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const [menuOpen, setMenuOpen] = useState(true);
  const [sampleLoading, setSampleLoading] = useState(false);
  const [syncUrl, setSyncUrl] = useState<string | null>(
    () => initialUrlParams.dataUrl ?? loadSavedDataUrl(),
  );
  const [syncing, setSyncing] = useState(false);
  const [syncNotice, setSyncNotice] = useState<string | null>(null);

  const veteransRef = useRef<Veteran[] | null>(veterans);
  const filterRef = useRef<FilterState>(filter);
  const calibrationRef = useRef<CalibrationBundle>(calibration);
  veteransRef.current = veterans;
  filterRef.current = filter;
  calibrationRef.current = calibration;

  const accept = useCallback((next: Veteran[], opts?: { preserveFilter?: boolean }) => {
    const enriched = enrichVeterans(next);
    setVeterans(enriched);
    setError(null);
    if (!opts?.preserveFilter) {
      setFilter(emptyFilter());
    }
    void saveRoster(enriched);
  }, []);

  useEffect(() => {
    registerWindowApi({
      getVeterans: () => veteransRef.current ?? [],
      getFilter: () => filterRef.current,
      getCalibration: () => calibrationRef.current,
      setFilter: (next) => setFilter(next),
      onAcceptVeterans: (next) => accept(next),
    });
  }, [accept]);

  const fetchRemoteRoster = useCallback(
    async (rawUrl: string, preserveFilter: boolean): Promise<boolean> => {
      const safeUrl = sanitizeRemoteDataUrl(rawUrl);
      if (!safeUrl) {
        setError("Enter a valid http:// or https:// URL.");
        return false;
      }
      setSyncing(true);
      setSyncNotice(null);
      try {
        const response = await fetch(safeUrl, { cache: "no-store" });
        if (!response.ok) {
          throw new Error(`Could not load remote roster (${response.status}).`);
        }
        const parsed = parseRosterText(await response.text());
        saveDataUrl(safeUrl);
        setSyncUrl(safeUrl);
        accept(parsed, { preserveFilter });
        return true;
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Could not sync remote roster.";
        setSyncNotice(msg);
        if (!veteransRef.current) setError(msg);
        return false;
      } finally {
        setSyncing(false);
      }
    },
    [accept],
  );

  const calUrl = useMemo(() => deriveCalibrationEndpoint(syncUrl), [syncUrl]);
  const simApiUrl = useMemo(() => deriveSimEndpoint(syncUrl), [syncUrl]);

  useEffect(() => {
    let cancelled = false;
    async function loadCalibration(url: string): Promise<CalibrationBundle> {
      const r = await fetch(url);
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return (await r.json()) as CalibrationBundle;
    }

    setCalStatus("loading");
    loadCalibration(calUrl)
      .catch((err) => {
        if (calUrl !== DEFAULT_CALIBRATION_URL) {
          return loadCalibration(DEFAULT_CALIBRATION_URL);
        }
        throw err;
      })
      .then((bundle) => {
        if (!cancelled && bundle && bundle.skills) {
          setCalibration(bundle);
          setCalStatus(Object.keys(bundle.skills).length > 0 ? "ready" : "fallback");
        }
      })
      .catch(() => {
        if (!cancelled) {
          setCalibration(emptyCalibrationBundle());
          setCalStatus("fallback");
        }
      });
    return () => {
      cancelled = true;
    };
  }, [calUrl]);

  useEffect(() => {
    let cancelled = false;
    const remoteUrl = initialUrlParams.dataUrl ?? loadSavedDataUrl();
    if (initialUrlParams.dataUrl) {
      saveDataUrl(initialUrlParams.dataUrl);
    }

    async function boot() {
      let hasCached = false;
      try {
        const stored = await loadRoster();
        if (!cancelled && stored && stored.length > 0) {
          const enriched = enrichVeterans(stored);
          setVeterans(enriched);
          void saveRoster(enriched);
          hasCached = true;
        }
      } finally {
        if (!cancelled && (!remoteUrl || hasCached)) {
          setReady(true);
        }
      }

      if (!cancelled && remoteUrl) {
        await fetchRemoteRoster(remoteUrl, true);
        if (!cancelled) setReady(true);
      }
    }

    void boot();
    return () => {
      cancelled = true;
    };
  }, [fetchRemoteRoster, initialUrlParams.dataUrl]);

  function loadText(text: string) {
    try {
      accept(parseRosterText(text));
    } catch (err) {
      setError(err instanceof ParseError ? err.message : "Could not read that dump.");
    }
  }

  async function loadSample() {
    setSampleLoading(true);
    setError(null);
    try {
      const response = await fetch(`${import.meta.env.BASE_URL}sample-data.json`);
      if (!response.ok) {
        throw new Error(`Could not load sample data (${response.status}).`);
      }
      loadText(await response.text());
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load sample data.");
    } finally {
      setSampleLoading(false);
    }
  }

  const evaluation = useMemo(
    () => (veterans ? evaluateRoster(veterans, filter) : null),
    [veterans, filter],
  );

  if (!ready) {
    return <p className={styles.boot}>{syncUrl ? "Loading synced roster…" : "Loading saved roster…"}</p>;
  }

  const legalFooter = (
    <footer className={styles.footer}>
      <span>Uma Legacy</span>
      <a href="./privacy.html">Privacy Policy</a>
      <a href="./terms.html">Terms of Service</a>
      <a href="mailto:pantplays@gmail.com">Contact</a>
    </footer>
  );

  if (!veterans) {
    return (
      <>
        <UploadPanel
          error={error}
          sampleLoading={sampleLoading}
          syncLoading={syncing}
          initialSyncUrl={syncUrl ?? ""}
          onText={loadText}
          onLoadSample={() => void loadSample()}
          onLoadUrl={(url) => void fetchRemoteRoster(url, true)}
        />
        {legalFooter}
      </>
    );
  }

  const rows = evaluation?.rows ?? [];
  const matchedKeys = evaluation?.matchedKeys ?? new Set<string>();

  return (
    <div className={styles.shell}>
      <header className={styles.bar}>
        <div className={styles.brandRow}>
          <div>
            <p className={styles.kicker}>Uma Legacy</p>
            <strong>{veterans.length} loaded</strong>
            {syncNotice ? <span className={styles.syncWarn}> · {syncNotice}</span> : null}
          </div>
          <nav className={styles.navTabs} role="tablist" aria-label="Workspace view">
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "legacy"}
              className={`${styles.navTab} ${activeTab === "legacy" ? styles.navTabOn : ""}`}
              onClick={() => setActiveTab("legacy")}
            >
              Legacy Search
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "tt"}
              className={`${styles.navTab} ${activeTab === "tt" ? styles.navTabOn : ""}`}
              onClick={() => setActiveTab("tt")}
            >
              Team Trials
            </button>
          </nav>
        </div>
        <div className={styles.barActions}>
          <CloudAccountBar
            apiOrigin={
              syncUrl ? (() => { try { return new URL(syncUrl).origin; } catch { return DEFAULT_CLOUD_API_ORIGIN; } })() : DEFAULT_CLOUD_API_ORIGIN
            }
            veterans={veterans}
          />
          {activeTab === "legacy" ? (
            <button type="button" className={styles.menuBtn} onClick={() => setMenuOpen((v) => !v)}>
              {menuOpen ? "Hide filters" : "Show filters"}
            </button>
          ) : null}
        </div>
      </header>
      {activeTab === "tt" ? (
        <TeamTrialsView
          veterans={veterans}
          calibration={calibration}
          calStatus={calStatus}
          config={ttConfig}
          simApiUrl={simApiUrl}
          onConfigChange={setTtConfig}
        />
      ) : (
        <>
          {menuOpen ? (
            <FilterPanel
              filter={filter}
              veterans={veterans}
              uqlDiagnostic={evaluation?.uqlDiagnostic ?? null}
              onChange={setFilter}
              onClearRoster={() => {
                setVeterans(null);
                setFilter(emptyFilter());
                setSyncUrl(null);
                setSyncNotice(null);
                clearSavedDataUrl();
                void clearRoster();
              }}
            />
          ) : null}
          <HorseGrid
            rows={rows}
            allVeterans={veterans}
            total={veterans.length}
            filter={filter}
            effectiveTargetCharaId={evaluation?.effectiveTargetCharaId ?? null}
            partner={evaluation?.partner ?? null}
            query={filter.query}
            sort={filter.sort}
            focus={focus}
            matchedKeys={matchedKeys}
            onQuery={(query) => setFilter({ ...filter, query })}
            onSort={(sort) => setFilter({ ...filter, sort })}
            onFocus={setFocus}
          />
        </>
      )}
      {legalFooter}
    </div>
  );
}
