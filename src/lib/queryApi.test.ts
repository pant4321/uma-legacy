import { describe, expect, it } from "vitest";
import sample from "../data/sample-roster.json";
import { parseDump } from "./parseDump";
import {
  buildUmaLegacyUrl,
  compactVeteransForSync,
  parseRosterPayload,
  parseRosterText,
  runPairQuery,
  runVeteranQuery,
} from "./queryApi";

describe("queryApi", () => {
  it("parses raw dumps, pre-parsed arrays, and { veterans } envelopes", () => {
    const rawParsed = parseRosterPayload(sample);
    expect(rawParsed).toHaveLength(2);

    const reparsedArray = parseRosterPayload(rawParsed);
    expect(reparsedArray).toHaveLength(2);
    expect(reparsedArray[0].name).toBe("Mejiro McQueen");

    const reparsedEnvelope = parseRosterText(JSON.stringify({ updatedAt: "2026-12-02", veterans: rawParsed }));
    expect(reparsedEnvelope).toHaveLength(2);
    expect(reparsedEnvelope[1].name).toBe("Oguri Cap");
  });

  it("runs single-parent UQL queries with compact summaries", () => {
    const veterans = parseDump(sample);
    const res = runVeteranQuery(veterans, {
      uql: "target = Narita Taishin and Stamina >= 1",
      limit: 5,
    });
    expect(res.totalRoster).toBe(2);
    expect(res.totalMatches).toBeGreaterThanOrEqual(1);
    expect(res.results[0].treeBlues.some((b) => b.name === "Stamina")).toBe(true);
    expect(res.results[0].affinity).not.toBeNull();
  });

  it("runs 2-parent pair queries", () => {
    const veterans = parseDump(sample);
    const res = runPairQuery(veterans, { target: "Narita Taishin", limit: 5 });
    expect(res.totalPairs).toBe(1);
    expect(res.results[0].p1.name).toBe("Mejiro McQueen");
    expect(res.results[0].p2.name).toBe("Oguri Cap");
    expect(res.results[0].affinity).toBeGreaterThan(0);
  });

  it("builds shareable uma-legacy URLs", () => {
    const url = buildUmaLegacyUrl({
      dataUrl: "https://uma-legacy-api.example.workers.dev/veterans",
      uql: "target = Narita Taishin and Power >= 3",
      target: "Narita Taishin",
    });
    const parsed = new URL(url);
    expect(parsed.searchParams.get("data")).toBe("https://uma-legacy-api.example.workers.dev/veterans");
    expect(parsed.searchParams.get("uql")).toBe("target = Narita Taishin and Power >= 3");
    expect(parsed.searchParams.get("target")).toBe("Narita Taishin");
  });

  it("compacts family spark duplicates without affecting queries or pairs", () => {
    const veterans = parseDump(sample);
    const compacted = compactVeteransForSync(veterans);
    expect(compacted[0].family.every((m) => m.sparks.length === 0)).toBe(true);
    expect(compacted[0].sparks.length).toBe(veterans[0].sparks.length);

    const qOrig = runVeteranQuery(veterans, { uql: "target = Narita Taishin and Stamina >= 1" });
    const qCompact = runVeteranQuery(compacted, { uql: "target = Narita Taishin and Stamina >= 1" });
    expect(qCompact.results).toEqual(qOrig.results);

    const pOrig = runPairQuery(veterans, { target: "Narita Taishin" });
    const pCompact = runPairQuery(compacted, { target: "Narita Taishin" });
    expect(pCompact.results).toEqual(pOrig.results);
  });
});
