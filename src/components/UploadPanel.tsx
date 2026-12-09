import { useState } from "react";
import styles from "./UploadPanel.module.css";

type Props = {
  error: string | null;
  sampleLoading?: boolean;
  syncLoading?: boolean;
  initialSyncUrl?: string;
  onText: (text: string) => void;
  onLoadSample: () => void;
  onLoadUrl: (url: string) => void;
};

export function UploadPanel({
  error,
  sampleLoading = false,
  syncLoading = false,
  initialSyncUrl = "",
  onText,
  onLoadSample,
  onLoadUrl,
}: Props) {
  const [paste, setPaste] = useState("");
  const [syncUrl, setSyncUrl] = useState(initialSyncUrl);
  const [dragging, setDragging] = useState(false);

  function readFile(file: File) {
    const reader = new FileReader();
    reader.onload = () => onText(String(reader.result ?? ""));
    reader.readAsText(file);
  }

  return (
    <section className={styles.wrap}>
      <header className={styles.hero}>
        <p className={styles.kicker}>Local roster</p>
        <h1>Search your veterans</h1>
        <p className={styles.lede}>
          Upload a dump from{" "}
          <a href="https://werseter.github.io/umadump/#top">umadump</a>. See
          instructions and download on their page.
        </p>
      </header>

      <label
        className={`${styles.drop} ${dragging ? styles.dragging : ""}`}
        onDragOver={(event) => {
          event.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(event) => {
          event.preventDefault();
          setDragging(false);
          const file = event.dataTransfer.files[0];
          if (file) readFile(file);
        }}
      >
        <input
          type="file"
          accept="application/json,.json"
          className={styles.file}
          onChange={(event) => {
            const file = event.target.files?.[0];
            if (file) readFile(file);
          }}
        />
        <strong>Drop data.json here</strong>
        <span>or click to choose a file</span>
      </label>

      <label className={styles.pasteLabel}>
        Or sync from URL
        <div className={styles.urlRow}>
          <input
            type="url"
            className={styles.urlInput}
            value={syncUrl}
            onChange={(event) => setSyncUrl(event.target.value)}
            placeholder="Paste your roster sync URL…"
          />
          <button
            type="button"
            className={styles.ghost}
            onClick={() => onLoadUrl(syncUrl)}
            disabled={syncLoading || !syncUrl.trim()}
          >
            {syncLoading ? "Loading…" : "Load URL"}
          </button>
        </div>
      </label>

      <label className={styles.pasteLabel}>
        Paste JSON
        <textarea
          className={styles.paste}
          value={paste}
          onChange={(event) => setPaste(event.target.value)}
          placeholder="Paste the contents of your data.json file here…"
          rows={6}
        />
      </label>
      <div className={styles.actions}>
        <button type="button" className={styles.primary} onClick={() => onText(paste)}>
          Load paste
        </button>
        <button
          type="button"
          className={styles.ghost}
          onClick={onLoadSample}
          disabled={sampleLoading}
        >
          {sampleLoading ? "Loading sample…" : "Load sample data.json"}
        </button>
      </div>
      {error ? <p className={styles.error}>{error}</p> : null}
    </section>
  );
}
