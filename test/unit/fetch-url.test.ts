import { describe, expect, it } from "vitest";
import { FETCH_HAZARD_PATTERNS, fetchURLAllowed, isFetchPrefix, nativeFetchRules } from "../../src/guard/fetch-url.js";

describe("isFetchPrefix", () => {
  it.each(["https://docs.aws.amazon.com/", "https://github.com/anomalyco/opencode/", "https://a-b.example.org/x.y/z_1~/"])(
    "accepts %s",
    (v) => expect(isFetchPrefix(v)).toBe(true),
  );
  it.each([
    "http://docs.aws.amazon.com/",
    "https://docs.aws.amazon.com",
    "https://Docs.aws.amazon.com/",
    "https://docs.aws.amazon.com:443/",
    "https://u@docs.aws.amazon.com/",
    "https://docs.aws.amazon.com/?q/",
    "https://docs.aws.amazon.com/a%20b/",
    "https://docs.aws.amazon.com/*/",
    "https://docs.aws.amazon.com/../",
    "https://docs.aws.amazon.com/./",
    "https://docs.aws.amazon.com/a/#/",
    "https://docs.aws.amazon.com/a b/",
    "https://docs.aws.amazon.com/a\\b/",
    "https://127.0.0.1/",
    "https://1.2.3.4.5/",
    "https://localhost/",
    "https://a.localhost/",
    "https://x.local/",
    "https://x.internal/",
    "https://x.home.arpa/",
    "https://x.lan/",
    "https://x.intranet/",
    "https://x.corp/",
    "https://example/",
    `https://a.example.org/${"a".repeat(250)}/`,
  ])("rejects %s", (v) => expect(isFetchPrefix(v)).toBe(false));
  it.each([undefined, null, 1, {}, ["https://a.test/"]])("rejects non-string %s", (v) => expect(isFetchPrefix(v)).toBe(false));
});

describe("fetchURLAllowed", () => {
  const allow = ["https://repo.freedom.test/org/repo/"];
  it.each(["https://repo.freedom.test/org/repo/", "https://repo.freedom.test/org/repo/blob/v1/README.md"])("allows %s", (u) =>
    expect(fetchURLAllowed(u, allow)).toBe(true),
  );
  it.each([
    "https://repo.freedom.test/org/repo",
    "https://repo.freedom.test/org/repo/x?y",
    "https://repo.freedom.test/org/repo/x#y",
    "https://repo.freedom.test/org/repo/a%20b",
    "https://repo.freedom.test/org/repo/../other/",
    "https://repo.freedom.test/org/repo/a\\b",
    "https://repo.freedom.test/org/repo/ü",
    `https://repo.freedom.test/org/repo/${"a".repeat(2049)}`,
    "https://REPO.freedom.test/org/repo/",
    "https://repo.freedom.test:443/org/repo/",
    "http://repo.freedom.test/org/repo/",
    "https://u@repo.freedom.test/org/repo/",
    "https://repo.freedom.test/org/repo/a b",
    "https://repo.freedom.test/org/repo/a\tb",
  ])("rejects %s", (u) => expect(fetchURLAllowed(u, allow)).toBe(false));
  it("rejects non-strings and an empty allowlist", () => {
    expect(fetchURLAllowed(undefined, allow)).toBe(false);
    expect(fetchURLAllowed(12, allow)).toBe(false);
    expect(fetchURLAllowed("https://repo.freedom.test/org/repo/", [])).toBe(false);
  });
});

describe("nativeFetchRules", () => {
  it("projects allow prefixes then hazard denies, frozen", () => {
    const rules = nativeFetchRules(["https://a.test/", "https://b.test/x/"]);
    expect(rules).toEqual([
      { action: "webfetch", resource: "https://a.test/*", effect: "allow" },
      { action: "webfetch", resource: "https://b.test/x/*", effect: "allow" },
      ...FETCH_HAZARD_PATTERNS.map((resource) => ({ action: "webfetch", resource, effect: "deny" })),
    ]);
    expect(Object.isFrozen(rules)).toBe(true);
    expect(nativeFetchRules([])).toEqual([]);
  });
  it("hazards are the proven RF-03 set", () => {
    expect([...FETCH_HAZARD_PATTERNS]).toEqual(["*/..", "*/..?*", "*%*", "*\t*", "*\n*", "*\r*"]);
  });
});
