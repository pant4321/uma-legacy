import { useCallback, useEffect, useRef, useState } from "react";
import type { Veteran } from "../types";
import styles from "./CloudAccountBar.module.css";

export const DEFAULT_CLOUD_API_ORIGIN = "https://uma.draftedge.website";
const SESSION_TOKEN_KEY = "uma-legacy:session-token";

type CloudUser = {
  id: number;
  handle: string;
  email: string | null;
  name: string | null;
  hasWriteToken: boolean;
};

type CloudProfile = {
  user: CloudUser;
  roster: { updatedAt: string; count: number } | null;
  dataUrl: string;
  uiUrl: string;
  ttUiUrl: string;
  mcpUrl?: string;
};

declare global {
  interface Window {
    google?: {
      accounts?: {
        id?: {
          initialize: (opts: {
            client_id: string;
            callback: (res: { credential?: string }) => void;
          }) => void;
          renderButton: (el: HTMLElement, opts: Record<string, unknown>) => void;
        };
      };
    };
  }
}

function loadSessionToken(): string | null {
  try {
    return window.localStorage.getItem(SESSION_TOKEN_KEY);
  } catch {
    return null;
  }
}

function saveSessionToken(token: string | null): void {
  try {
    if (token) window.localStorage.setItem(SESSION_TOKEN_KEY, token);
    else window.localStorage.removeItem(SESSION_TOKEN_KEY);
  } catch {
    // ignore
  }
}

function loadGoogleGsiScript(): Promise<void> {
  if (window.google?.accounts?.id) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>(
      'script[src="https://accounts.google.com/gsi/client"]',
    );
    if (existing) {
      existing.addEventListener("load", () => resolve(), { once: true });
      existing.addEventListener("error", () => reject(new Error("Failed to load Google Sign-In.")), {
        once: true,
      });
      return;
    }
    const script = document.createElement("script");
    script.src = "https://accounts.google.com/gsi/client";
    script.async = true;
    script.defer = true;
    script.onload = () => resolve();
    script.onerror = () => reject(new Error("Failed to load Google Sign-In."));
    document.head.appendChild(script);
  });
}

type Props = {
  apiOrigin: string;
  veterans: Veteran[];
};

export function CloudAccountBar({ apiOrigin, veterans }: Props) {
  const [googleClientId, setGoogleClientId] = useState<string | null>(null);
  const [sessionToken, setSessionToken] = useState<string | null>(loadSessionToken);
  const [profile, setProfile] = useState<CloudProfile | null>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [handleDraft, setHandleDraft] = useState("");
  const [cliToken, setCliToken] = useState<string | null>(null);
  const gsiBtnRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch(`${apiOrigin}/auth/config`)
      .then((r) => (r.ok ? (r.json() as Promise<{ googleEnabled?: boolean; googleClientId?: string }>) : null))
      .then((cfg) => {
        if (!cancelled && cfg?.googleEnabled && cfg.googleClientId) {
          setGoogleClientId(cfg.googleClientId);
        }
      })
      .catch(() => {
        // Cloud auth optional; keep silent if unreachable
      });
    return () => {
      cancelled = true;
    };
  }, [apiOrigin]);

  const fetchMe = useCallback(
    async (token: string) => {
      const res = await fetch(`${apiOrigin}/me`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) {
        if (res.status === 401) {
          saveSessionToken(null);
          setSessionToken(null);
          setProfile(null);
        }
        return;
      }
      const data = (await res.json()) as CloudProfile;
      setProfile(data);
      setHandleDraft(data.user.handle);
    },
    [apiOrigin],
  );

  useEffect(() => {
    if (sessionToken && googleClientId) {
      void fetchMe(sessionToken);
    }
  }, [sessionToken, googleClientId, fetchMe]);

  useEffect(() => {
    if (!open || !googleClientId || profile || !gsiBtnRef.current) return;
    let cancelled = false;
    loadGoogleGsiScript()
      .then(() => {
        if (cancelled || !gsiBtnRef.current || !window.google?.accounts?.id) return;
        window.google.accounts.id.initialize({
          client_id: googleClientId,
          callback: async (resp) => {
            if (!resp.credential) return;
            setBusy(true);
            setNotice(null);
            try {
              const authRes = await fetch(`${apiOrigin}/auth/google`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ credential: resp.credential }),
              });
              const json = (await authRes.json()) as CloudProfile & {
                sessionToken?: string;
                error?: string;
              };
              if (!authRes.ok || !json.sessionToken) {
                throw new Error(json.error || "Sign-in failed.");
              }
              saveSessionToken(json.sessionToken);
              setSessionToken(json.sessionToken);
              setProfile(json);
              setHandleDraft(json.user.handle);
            } catch (err) {
              setNotice(err instanceof Error ? err.message : "Sign-in failed.");
            } finally {
              setBusy(false);
            }
          },
        });
        gsiBtnRef.current.innerHTML = "";
        window.google.accounts.id.renderButton(gsiBtnRef.current, {
          theme: "filled_black",
          size: "medium",
          text: "signin_with",
        });
      })
      .catch((err) => {
        if (!cancelled) setNotice(err instanceof Error ? err.message : "Google Sign-In unavailable.");
      });
    return () => {
      cancelled = true;
    };
  }, [open, googleClientId, profile, apiOrigin]);

  if (!googleClientId) return null;

  async function publishCurrentRoster() {
    if (!sessionToken) return;
    setBusy(true);
    setNotice(null);
    try {
      const res = await fetch(`${apiOrigin}/me/veterans`, {
        method: "PUT",
        headers: {
          Authorization: `Bearer ${sessionToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ veterans }),
      });
      const json = (await res.json()) as { count?: number; error?: string };
      if (!res.ok) throw new Error(json.error || "Publish failed.");
      await fetchMe(sessionToken);
      setNotice(`Published ${json.count ?? veterans.length} veterans.`);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : "Publish failed.");
    } finally {
      setBusy(false);
    }
  }

  async function saveHandle() {
    if (!sessionToken || !handleDraft.trim()) return;
    setBusy(true);
    setNotice(null);
    try {
      const res = await fetch(`${apiOrigin}/me`, {
        method: "PATCH",
        headers: {
          Authorization: `Bearer ${sessionToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ handle: handleDraft.trim() }),
      });
      const json = (await res.json()) as { error?: string };
      if (!res.ok) throw new Error(json.error || "Could not update handle.");
      await fetchMe(sessionToken);
      setNotice("Handle updated.");
    } catch (err) {
      setNotice(err instanceof Error ? err.message : "Could not update handle.");
    } finally {
      setBusy(false);
    }
  }

  async function rotateCliToken() {
    if (!sessionToken) return;
    setBusy(true);
    setNotice(null);
    try {
      const res = await fetch(`${apiOrigin}/me/token`, {
        method: "POST",
        headers: { Authorization: `Bearer ${sessionToken}` },
      });
      const json = (await res.json()) as { writeToken?: string; error?: string };
      if (!res.ok || !json.writeToken) throw new Error(json.error || "Could not create token.");
      setCliToken(json.writeToken);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : "Could not create token.");
    } finally {
      setBusy(false);
    }
  }

  function signOut() {
    saveSessionToken(null);
    setSessionToken(null);
    setProfile(null);
    setCliToken(null);
    setNotice(null);
  }

  return (
    <div className={styles.wrap}>
      <button type="button" className={styles.triggerBtn} onClick={() => setOpen((v) => !v)}>
        {profile ? `@${profile.user.handle}` : "Cloud Share"}
      </button>

      {open ? (
        <div className={styles.popover} role="dialog" aria-label="Cloud account and sharing">
          {!profile ? (
            <div className={styles.panelCol}>
              <p className={styles.hint}>
                Sign in with Google to publish your roster and get a shareable link.
              </p>
              <div ref={gsiBtnRef} />
            </div>
          ) : (
            <div className={styles.panelCol}>
              <div className={styles.rowBetween}>
                <strong>@{profile.user.handle}</strong>
                <button type="button" className={styles.linkBtn} onClick={signOut}>
                  Sign out
                </button>
              </div>
              <p className={styles.meta}>
                {profile.roster
                  ? `Cloud: ${profile.roster.count} veterans (${profile.roster.updatedAt.slice(0, 10)})`
                  : "No cloud roster published yet."}
              </p>

              <button
                type="button"
                className={styles.primaryBtn}
                disabled={busy}
                onClick={() => void publishCurrentRoster()}
              >
                {busy ? "Working…" : `Publish ${veterans.length} Veterans`}
              </button>

              {profile.roster ? (
                <div className={styles.linksBox}>
                  <span className={styles.shareLabel}>Share handle URL (`/u/{profile.user.handle}`)</span>
                  <div className={styles.handleRow}>
                    <a href={profile.uiUrl} target="_blank" rel="noreferrer">
                      Legacy Link
                    </a>
                    <span>·</span>
                    <a href={profile.ttUiUrl} target="_blank" rel="noreferrer">
                      Team Trials Link
                    </a>
                    <button
                      type="button"
                      className={styles.linkBtn}
                      onClick={() => {
                        void navigator.clipboard?.writeText(profile.uiUrl);
                        setNotice("Copied share link!");
                      }}
                    >
                      Copy
                    </button>
                    <span>·</span>
                    <button
                      type="button"
                      className={styles.linkBtn}
                      title={profile.mcpUrl ?? `${apiOrigin}/u/${encodeURIComponent(profile.user.handle)}/mcp`}
                      onClick={() => {
                        const mcpUrl =
                          profile.mcpUrl ?? `${apiOrigin}/u/${encodeURIComponent(profile.user.handle)}/mcp`;
                        void navigator.clipboard?.writeText(mcpUrl);
                        setNotice(`Copied MCP URL: ${mcpUrl}`);
                      }}
                    >
                      Copy MCP
                    </button>
                  </div>
                </div>
              ) : null}

              <div className={styles.handleRow}>
                <input
                  type="text"
                  value={handleDraft}
                  onChange={(e) => setHandleDraft(e.target.value)}
                  className={styles.input}
                  aria-label="Trainer handle"
                />
                <button
                  type="button"
                  className={styles.ghostBtn}
                  disabled={busy}
                  onClick={() => void saveHandle()}
                >
                  Save handle
                </button>
              </div>

              <button
                type="button"
                className={styles.ghostBtn}
                disabled={busy}
                onClick={() => void rotateCliToken()}
              >
                Generate CLI Sync Token
              </button>

              {cliToken ? (
                <code className={styles.tokenBox} title="Save to .env.local as UMA_WRITE_TOKEN">
                  {cliToken}
                </code>
              ) : null}
            </div>
          )}
          {notice ? <p className={styles.notice}>{notice}</p> : null}
        </div>
      ) : null}
    </div>
  );
}
