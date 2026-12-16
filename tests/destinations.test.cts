import test from "node:test";
import assert from "node:assert/strict";
import { normalizeDestinations } from "../electron/destinations.cjs";
import { buildConfig } from "../electron/config.cjs";
import { parseUri } from "../electron/subscription.cjs";
const profile = parseUri(
  "vless://00000000-0000-4000-8000-000000000001@example.org:443",
);
test("destination validation handles IDNs, IPv4, IPv6 and invalid prefixes", () => {
  assert.deepEqual(
    normalizeDestinations([
      "EXAMPLE.org.",
      "example.org",
      "пример.рф",
      "10.0.0.1",
      "::1",
      "10.0.0.0/8",
    ]),
    [
      "example.org",
      "xn--e1afmkfd.xn--p1ai",
      "10.0.0.1/32",
      "::1/128",
      "10.0.0.0/8",
    ],
  );
  for (const bad of [
    "https://example.org",
    "10.0.0.1/33",
    "::/129",
    "999.999.999.999",
    "",
  ])
    assert.throws(() => normalizeDestinations([bad]));
});
test("destination-only split routing works in either direction and leaves all mode unchanged", () => {
  for (const mode of ["include", "exclude", "all"] as const) {
    const cfg = buildConfig({
      mode,
      profiles: [profile],
      selectedId: profile.id,
      controller: "127.0.0.1:12345",
      secret: "test",
      destinations: ["example.org", "10.0.0.0/8"],
    });
    const expected =
      mode === "include"
        ? "node-" + profile.id
        : mode === "exclude"
          ? "direct"
          : undefined;
    assert.equal(
      cfg.route.rules.find((r) => r.domain_suffix)?.outbound,
      expected,
    );
    assert.equal(cfg.route.rules.find((r) => r.ip_cidr)?.outbound, expected);
  }
});
