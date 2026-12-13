import { DonateButton } from "./components/DonateButton";
import { useSmallScreen } from "./lib/useSmallScreen";
import { clearRunHistories, forgetRun, rosterFingerprint } from "./lib/optimizerSession";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CloudAccountBar, DEFAULT_CLOUD_API_ORIGIN } from "./components/CloudAccountBar";
import { CmView } from "./components/CmView";
import { FilterPanel } from "./components/FilterPanel";
import { HorseGrid } from "./components/HorseGrid";
import {
  parseInitialTtParams,
  TeamTrialsView,
  type TtUiConfig,
} from "./components/TeamTrialsView";
import { UploadPanel } from "./components/UploadPanel";
import { emptyFilter, enrichVeterans, evaluateRoster } from "./lib/filter";
import { ParseError } from "./lib/parseDump";
import { parseRosterText } from "./lib/queryApi";
import { clearRoster, loadRoster, saveRoster } from "./lib/storage";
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

type AppTab = "legacy" | "tt" | "cm";

function initialTabFromUrl(): AppTab {
  const tab = new URLSearchParams(window.location.search).get("tab");
  if (tab === "tt" || tab === "team-trials") return "tt";
  if (tab === "cm" || tab === "champions-meeting") return "cm";
  return "legacy";
}

export default function App() {
  const initialUrlParams = useMemo(() => parseAppUrlParams(window.location.search), []);
  const [activeTab, setActiveTab] = useState<AppTab>(initialTabFromUrl);
  const [visited, setVisited] = useState(() => new Set([activeTab]));
  function switchTab(tab: AppTab) {
    setVisited(prev => new Set(prev).add(tab));
    setActiveTab(tab);
    const url = new URL(window.location.href);
    url.searchParams.set("tab", tab);
    window.history.replaceState(window.history.state, "", url);
  }
  const [veterans, setVeterans] = useState<Veteran[] | null>(null);
  const [ttConfig, setTtConfig] = useState<TtUiConfig>(() =>
    parseInitialTtParams(window.location.search),
  );
  const [filter, setFilter] = useState<FilterState>(() =>
    buildFilterFromUrlParams(initialUrlParams, emptyFilter()),
  );
  const [focus, setFocus] = useState<SparkFocus>("all");
  const [error, setError] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const small = useSmallScreen();
  const [menuOpen, setMenuOpen] = useState<boolean | null>(null);
  const filtersVisible = menuOpen ?? !small;
  const [sampleLoading, setSampleLoading] = useState(false);
  const [syncUrl, setSyncUrl] = useState<string | null>(
    () => initialUrlParams.dataUrl ?? loadSavedDataUrl(),
  );
  const [syncing, setSyncing] = useState(false);
  const [syncNotice, setSyncNotice] = useState<string | null>(null);

  const veteransRef = useRef<Veteran[] | null>(veterans);
  const filterRef = useRef<FilterState>(filter);
  veteransRef.current = veterans;
  filterRef.current = filter;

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

  useEffect(() => {
    let cancelled = false;
    const prevSavedUrl = loadSavedDataUrl();
    const remoteUrl = initialUrlParams.dataUrl ?? prevSavedUrl;
    const explicitNewDataUrl = Boolean(initialUrlParams.dataUrl && initialUrlParams.dataUrl !== prevSavedUrl);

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
        if (!cancelled && (!remoteUrl || (hasCached && !explicitNewDataUrl))) {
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

  const rosterKey = useMemo(() => veterans ? rosterFingerprint(veterans) : "", [veterans]);

  if (!ready) {
    return <p className={styles.boot}>{syncUrl ? "Loading synced roster…" : "Loading saved roster…"}</p>;
  }

  const legalFooter = (
    <footer className={styles.footer}>
      <span>Uma Legacy</span>
      <a href="./privacy.html">Privacy Policy</a>
      <a href="./terms.html">Terms of Service</a>
      <a href="mailto:pantplays@gmail.com">Contact</a>
      <DonateButton />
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
    <div id="top" className={styles.shell}>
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
              onClick={() => switchTab("legacy")}
              aria-label="Legacy Search"
            >
              <span className={styles.longLabel}>Legacy Search</span>
              <span className={styles.shortLabel}>Search</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "tt"}
              className={`${styles.navTab} ${activeTab === "tt" ? styles.navTabOn : ""}`}
              onClick={() => switchTab("tt")}
              aria-label="Team Trials"
            >
              <span className={styles.longLabel}>Team Trials</span>
              <span className={styles.shortLabel}>TT</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "cm"}
              className={`${styles.navTab} ${activeTab === "cm" ? styles.navTabOn : ""}`}
              onClick={() => switchTab("cm")}
              aria-label="Champions Meeting"
            >
              <span className={styles.longLabel}>Champions Meeting</span>
              <span className={styles.shortLabel}>CM</span>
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
            <button type="button" aria-expanded={filtersVisible} className={styles.menuBtn} onClick={() => setMenuOpen(!filtersVisible)}>
              {filtersVisible ? "Hide filters" : "Show filters"}
            </button>
          ) : null}
        </div>
      </header>
      {visited.has("tt") && (
        <div hidden={activeTab !== "tt"} key={`tt-${rosterKey}`}>
          <TeamTrialsView
            rosterKey={rosterKey}
            veterans={veterans}
            config={ttConfig}
            onConfigChange={setTtConfig}
          />
        </div>
      )}
      {visited.has("cm") && (
        <div hidden={activeTab !== "cm"} key={`cm-${rosterKey}`}>
          <CmView
            rosterKey={rosterKey}
            veterans={veterans}
            apiOrigin={
              syncUrl ? (() => { try { return new URL(syncUrl).origin; } catch { return DEFAULT_CLOUD_API_ORIGIN; } })() : DEFAULT_CLOUD_API_ORIGIN
            }
          />
        </div>
      )}
      {activeTab === "legacy" && (
        <>
          {filtersVisible ? (
            <FilterPanel
              filter={filter}
              veterans={veterans}
              uqlDiagnostic={evaluation?.uqlDiagnostic ?? null}
              onChange={setFilter}
              onClearRoster={() => {
                clearRunHistories();
                forgetRun("tt");
                forgetRun("cm");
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
