# Uma Legacy Cloud Sync + Gemini App Setup

This setup connects your local `veterans.json` dump to:
1. **Cloudflare Worker (`worker/`)** — holds your latest pre-parsed roster in Cloudflare KV with **token-protected writes** (`PUT /veterans`) and **public read-only query endpoints** (`GET /veterans`, `GET /query`, `GET /pairs`).
2. **Manual Sync CLI (`scripts/sync.mjs` + `sync-veterans.cmd`)** — strips unused raw fields locally and uploads your latest `veterans.json` in under a second whenever you trigger it (no background process).
3. **`uma-legacy` Web App (`?data=` & `?uql=`)** — opens any query returned by Gemini directly in the UI with your latest synced roster.

---

## 1. Deploy the Cloudflare Worker (5 minutes, Free Tier)

From `worker/`:

```powershell
cd worker
npm install
npx wrangler login
npx wrangler kv namespace create ROSTER_KV
```

Copy the `id` printed by `wrangler kv namespace create ROSTER_KV` into `worker/wrangler.toml`:

```toml
[[kv_namespaces]]
binding = "ROSTER_KV"
id = "YOUR_KV_NAMESPACE_ID"
```

Generate a random write secret (PowerShell):

```powershell
$token = [Convert]::ToBase64String((1..32 | ForEach-Object { Get-Random -Maximum 256 }))
$token
```

Store that token as a Cloudflare secret and deploy:

```powershell
npx wrangler secret put WRITE_TOKEN
# Paste $token when prompted

npx wrangler deploy
```

Note the deployed Worker URL, e.g. `https://uma-legacy-api.<your-subdomain>.workers.dev`.

---

## 2. Configure & Run Manual Sync

In the repo root (`uma-legacy/`):

1. Copy `.env.local.example` to `.env.local` and fill in your Worker URL + `$token`:

   ```dotenv
   UMA_WORKER_URL=https://uma-legacy-api.<your-subdomain>.workers.dev
   UMA_WRITE_TOKEN=<the same token you put in wrangler secret>
   ```

2. Run a sync anytime by double-clicking **`sync-veterans.cmd`** (or running `npm run sync`). It skips unchanged dumps automatically; pass `--force` to re-upload anyway.

---

## 3. Publish the Updated `uma-legacy` Site

Rebuild `dist/` and commit `index.html` + `assets/` so GitHub Pages gets `?data=` and `?uql=` support:

```powershell
npm run build
```

You can also visit once on any browser:
`https://pant4321.github.io/uma-legacy/?data=https://uma-legacy-api.<your-subdomain>.workers.dev/veterans`
(It remembers the sync URL in `localStorage` and refreshes automatically on future visits.)

---

## 4. Create the Gemini App Skill (for Gemini Tasks)

In the Gemini app:
1. Enable **Network Access for the Remote Computer** in Tasks/Settings so Gemini Tasks can fetch your Worker URL.
2. Create a new **Skill** (e.g. `uma-veterans`) with the instructions below (replace `YOUR_WORKER_URL`):

```markdown
---
name: uma-veterans
description: Query my live Umamusume veteran roster using my uma-legacy Worker API and return ranked parent / 2-parent pair recommendations with a clickable uma-legacy link.
---

# Uma Veterans Search

When I ask about my Umamusume veterans, parents, grandparents, sparks, affinity, or 2-parent pairs, run this inside **Tasks (Remote Computer)** with Python or curl against my live Worker API:

Base URL: `https://uma-legacy-api.YOUR_SUBDOMAIN.workers.dev`

## Endpoints
- Single-parent UQL search:
  `GET {BASE}/query?uql=<URL_ENCODED_UQL>&target=<TRAINEE_OR_INTERMEDIATE_PARENT>&limit=15`
  (Add `&format=text` for compact plain text, or read JSON directly.)
- Best 2-parent pairs:
  `GET {BASE}/pairs?target=<TRAINEE>&uql=<OPTIONAL_UQL>&limit=10`
- Optimize Team Trials 15-Uma roster:
  `GET {BASE}/tt-team?mode=expected&statsWeight=balanced&supportBonus=25&oppMargin=5000&allowDupStyle=true&lock=...&exclude=...`
- Score custom Team Trials lineup:
  `POST {BASE}/tt-score` (or `GET {BASE}/tt-score?slots=sprint:123:front:ace,...`)

## UQL Quick Rules
- Always include `target = <Character>` when evaluating affinity or building a direct parent.
- Spark counts in UQL evaluate `TREE_SLOTS` (`self + parent1 + parent2`; great-grandparents do NOT roll).
- Use `main.<Factor>` for stars on the veteran herself (up to 3★).
- Examples:
  - `target = Narita Taishin and (Power + Stamina) >= 8 and (Medium >= 2 or End Closer >= 2) and affinity >= 40 and optional white in (Straightaway Spurt, Medium Corners ○, priority = 0) and lineage white in (Uma Stan, Tail Held High, priority = 1) sort by score`
- If querying for a **Grandparent** under an intermediate parent you plan to train next, set `target = <NextParentToBuild>` instead of the final trainee.

## Response Format
1. Check `updatedAt` from the response so I know how fresh the roster is.
2. Present the top 3–5 picks with: **Name `[Title]` (ID)**, **Rank Score**, **Affinity grade & score**, **G1 wins**, **Main + Tree Blues/Pinks**, and **matched Whites**.
3. Always include the exact **`uiUrl`** returned by the API as a clickable markdown link so I can open that exact query in `uma-legacy`.
```
