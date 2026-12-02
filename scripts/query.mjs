import { readFile } from "node:fs/promises";
import path from "node:path";
import { createServer } from "vite";

function parseArgs(argv) {
  const out = { file: "", uql: "", target: "", pairs: false, limit: 10, json: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--file" && argv[i + 1]) out.file = argv[++i];
    else if (arg === "--uql" && argv[i + 1]) out.uql = argv[++i];
    else if (arg === "--target" && argv[i + 1]) out.target = argv[++i];
    else if (arg === "--limit" && argv[i + 1]) out.limit = Number(argv[++i]) || 10;
    else if (arg === "--pairs") out.pairs = true;
    else if (arg === "--json") out.json = true;
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));
if (!args.file) {
  console.error(
    'Usage: npm run query -- --file <dump.json> [--uql "<query>"] [--target "Narita Taishin"] [--pairs] [--limit 10] [--json]',
  );
  process.exit(1);
}

const root = path.resolve(import.meta.dirname, "..");
const server = await createServer({
  root,
  server: { middlewareMode: true },
  appType: "custom",
  logLevel: "silent",
});

try {
  const [{ parseDumpText }, { emptyFilter, evaluateRoster }, { findBestPairs }, { resolveCharacterId }] =
    await Promise.all([
      server.ssrLoadModule("/src/lib/parseDump.ts"),
      server.ssrLoadModule("/src/lib/filter.ts"),
      server.ssrLoadModule("/src/lib/pairs.ts"),
      server.ssrLoadModule("/src/lib/uql.ts"),
    ]);

  const raw = await readFile(path.resolve(args.file), "utf8");
  const veterans = parseDumpText(raw);
  const filter = emptyFilter();
  if (args.uql) {
    filter.mode = "uql";
    filter.uql = args.uql;
    filter.sort = "priorityScore";
  }
  if (args.target) {
    filter.affinity.targetCharaId = resolveCharacterId(args.target);
  }

  const evalRes = evaluateRoster(veterans, filter);
  if (args.pairs) {
    const targetId = evalRes.effectiveTargetCharaId ?? (args.target ? resolveCharacterId(args.target) : 0) ?? 0;
    const pairs = findBestPairs({
      targetCharaId: targetId,
      veterans,
      filter,
      limit: args.limit,
    });
    if (args.json) {
      console.log(JSON.stringify(pairs.map((p) => ({
        p1: { id: p.p1.id, name: p.p1.name, rankScore: p.p1.rankScore },
        p2: { id: p.p2.id, name: p.p2.name, rankScore: p.p2.rankScore },
        affinity: p.affinity.total,
        grade: p.affinity.grade,
        combinedScore: p.combinedScore,
        blueSummary: p.blueSummary,
        pinkSummary: p.pinkSummary,
        whiteCount: p.whiteCount,
        whiteStars: p.whiteStars,
        matchedPriorities: p.matchedPriorities,
      })), null, 2));
    } else {
      console.log(`Loaded ${veterans.length} veterans -> Top ${pairs.length} pairs:`);
      pairs.forEach((p, idx) => {
        console.log(
          `${idx + 1}. ${p.p1.name} (${p.p1.rankScore}) + ${p.p2.name} (${p.p2.rankScore}) | Score ${p.combinedScore} | ${p.affinity.grade} Aff ${p.affinity.total} | Whites ${p.whiteCount} (${p.whiteStars}★)`,
        );
      });
    }
  } else {
    const top = evalRes.rows.slice(0, args.limit);
    if (args.json) {
      console.log(JSON.stringify({
        totalMatches: evalRes.rows.length,
        diagnostic: evalRes.uqlDiagnostic,
        results: top.map((r) => ({
          id: r.veteran.id,
          name: r.veteran.name,
          rankScore: r.veteran.rankScore,
          affinity: r.affinity?.total ?? null,
          grade: r.affinity?.grade ?? null,
          priorityScore: r.priority.score,
          tiers: r.priority.tiers,
          whiteCount: r.veteran.whiteCount,
          whiteStars: r.veteran.whiteStars,
          g1Wins: r.veteran.g1WinCount ?? r.veteran.winSaddleCount,
        })),
      }, null, 2));
    } else {
      console.log(`Loaded ${veterans.length} veterans -> ${evalRes.rows.length} matches (showing top ${top.length}):`);
      top.forEach((r, idx) => {
        const tiers = r.priority.tiers.map((t) => `P${t.priority}:${t.matchedCount}/${t.totalCount}`).join(" ");
        console.log(
          `${idx + 1}. ${r.veteran.name} (${r.veteran.rankScore}) [ID ${r.veteran.id}] | Score ${r.priority.score} ${tiers} | Aff ${r.affinity ? `${r.affinity.grade}${r.affinity.total}` : "-"} | Whites ${r.veteran.whiteCount} (${r.veteran.whiteStars}★) | G1 ${r.veteran.g1WinCount ?? r.veteran.winSaddleCount}`,
        );
      });
    }
  }
} finally {
  await server.close();
}
