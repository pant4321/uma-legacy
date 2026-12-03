import { describe, expect, it } from "vitest";
import { emptyFilter } from "./filter";
import { buildFilterFromUrlParams, parseAppUrlParams, sanitizeRemoteDataUrl } from "./urlParams";

describe("urlParams", () => {
  it("accepts only http/https data URLs", () => {
    expect(sanitizeRemoteDataUrl("https://example.workers.dev/veterans")).toBe(
      "https://example.workers.dev/veterans",
    );
    expect(sanitizeRemoteDataUrl("javascript:alert(1)")).toBeNull();
    expect(sanitizeRemoteDataUrl("file:///C:/veterans.json")).toBeNull();
  });

  it("parses UQL, target, sort, and query from URL search", () => {
    const params = parseAppUrlParams(
      "?data=https%3A%2F%2Fexample.workers.dev%2Fveterans&uql=Power+%3E%3D+3&target=Narita+Taishin&q=McQueen",
    );
    expect(params.dataUrl).toBe("https://example.workers.dev/veterans");
    expect(params.uql).toBe("Power >= 3");
    expect(params.target).toBe("Narita Taishin");
    expect(params.q).toBe("McQueen");

    const filter = buildFilterFromUrlParams(params, emptyFilter());
    expect(filter.mode).toBe("uql");
    expect(filter.uql).toBe("Power >= 3");
    expect(filter.sort).toBe("priorityScore");
    expect(filter.query).toBe("McQueen");
    expect(filter.affinity?.targetCharaId).toBeGreaterThan(0);
  });
});
