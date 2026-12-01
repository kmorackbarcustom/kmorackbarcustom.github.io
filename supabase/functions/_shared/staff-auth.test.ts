import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  decodeStaffPasscodeHeader,
  createShortTtlCache,
  forwardedClientIp,
  issueStaffSessionToken,
  issueStaffSessionTokenV2,
  STAFF_SESSION_V2_MAX_TTL_MS,
  STAFF_SESSION_V2_TTL_MS,
  STAFF_VERIFIER_CACHE_TTL_MS,
  staffIpFingerprint,
  staffPasscodeMatches,
  staffSessionTokenMatches,
  staffSessionTokenMatchesAny,
  staffSessionV2NeedsRenewal,
  staffSessionV2TokenMatches,
  renewStaffSessionTokenV2,
  renewVerifiedStaffReplySession,
  staffVerifierHashFromValue,
} from "./staff-auth.ts";

function tamperSignature(token: string, signatureIndex: number): string {
  const parts = token.split(".");
  const encoded = parts[signatureIndex].replace(/-/g, "+").replace(/_/g, "/");
  const bytes = Uint8Array.from(atob(encoded), (char) => char.charCodeAt(0));
  bytes[0] ^= 1;
  parts[signatureIndex] = btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
  return parts.join(".");
}

Deno.test("staff authentication helpers normalize and conceal client identity", async () => {
  const request = new Request("https://example.test", {
    headers: { "x-forwarded-for": "203.0.113.9, 10.0.0.1" },
  });
  assertEquals(forwardedClientIp(request), "203.0.113.9");
  assertEquals(
    forwardedClientIp(new Request("https://example.test")),
    null,
  );

  const fingerprint = await staffIpFingerprint(
    "203.0.113.9",
    "synthetic-test-passcode",
  );
  assertEquals(/^[0-9a-f]{64}$/.test(fingerprint), true);
  assertEquals(fingerprint.includes("203.0.113.9"), false);
  assertEquals(
    await staffIpFingerprint("203.0.113.9", "other-test-passcode") ===
      fingerprint,
    false,
  );
});

Deno.test("staff passcode comparison handles equal and unequal lengths", async () => {
  assertEquals(
    await staffPasscodeMatches("synthetic-passcode", "synthetic-passcode"),
    true,
  );
  assertEquals(
    await staffPasscodeMatches("synthetic-passcode", "other-passcode"),
    false,
  );
  assertEquals(await staffPasscodeMatches("short", "longer-passcode"), false);
});

Deno.test("staff session token is signed, tamper-resistant, and expires", async () => {
  const now = 1_800_000_000_000;
  const token = await issueStaffSessionToken(
    "synthetic-service-secret",
    "synthetic-passcode",
    now,
  );
  assertEquals(
    await staffSessionTokenMatches(
      token,
      "synthetic-service-secret",
      "synthetic-passcode",
      now,
    ),
    true,
  );
  assertEquals(
    await staffSessionTokenMatches(
      token,
      "different-secret",
      "synthetic-passcode",
      now,
    ),
    false,
  );
  assertEquals(
    await staffSessionTokenMatches(
      token,
      "synthetic-service-secret",
      "rotated-passcode",
      now,
    ),
    false,
  );
  assertEquals(
    await staffSessionTokenMatches(
      token,
      "synthetic-service-secret",
      "synthetic-passcode",
      now + 8 * 60 * 60 * 1000,
    ),
    false,
  );
  assertEquals(
    await staffSessionTokenMatches(
      tamperSignature(token, 2),
      "synthetic-service-secret",
      "synthetic-passcode",
      now,
    ),
    false,
  );
});

Deno.test("staff v2 session is verifier-bound, bounded, tamper-resistant, and renewable", async () => {
  const now = 1_800_000_000_000;
  const serviceSecret = "synthetic-service-secret";
  const verifierHash = "a".repeat(64);
  const token = await issueStaffSessionTokenV2(
    serviceSecret,
    verifierHash,
    now,
  );
  assertEquals(token.startsWith("v2."), true);
  assertEquals(
    await staffSessionV2TokenMatches(token, serviceSecret, verifierHash, now),
    true,
  );
  assertEquals(
    await staffSessionV2TokenMatches(token, serviceSecret, "b".repeat(64), now),
    false,
  );
  assertEquals(
    await staffSessionV2TokenMatches(
      token,
      "different-service-secret",
      verifierHash,
      now,
    ),
    false,
  );
  assertEquals(
    await staffSessionV2TokenMatches(
      token,
      serviceSecret,
      verifierHash,
      now + STAFF_SESSION_V2_TTL_MS,
    ),
    false,
  );
  assertEquals(
    await staffSessionV2TokenMatches(
      tamperSignature(token, 4),
      serviceSecret,
      verifierHash,
      now,
    ),
    false,
  );
  assertEquals(
    await staffSessionV2TokenMatches(
      "v2.123.bad",
      serviceSecret,
      verifierHash,
      now,
    ),
    false,
  );
  assertEquals(
    await staffSessionV2TokenMatches(
      token,
      serviceSecret,
      verifierHash,
      now + STAFF_SESSION_V2_MAX_TTL_MS,
    ),
    false,
  );
  const maxLifetimeToken = await issueStaffSessionTokenV2(
    serviceSecret,
    verifierHash,
    now,
    STAFF_SESSION_V2_MAX_TTL_MS,
  );
  assertEquals(
    await staffSessionV2TokenMatches(
      maxLifetimeToken,
      serviceSecret,
      verifierHash,
      now,
    ),
    true,
  );
  const issuedAt = now;
  let renewalNow = now;
  let renewable = await issueStaffSessionTokenV2(
    serviceSecret,
    verifierHash,
    issuedAt,
    STAFF_SESSION_V2_TTL_MS,
    issuedAt,
  );
  while (renewalNow + STAFF_SESSION_V2_TTL_MS < issuedAt + STAFF_SESSION_V2_MAX_TTL_MS) {
    renewalNow += STAFF_SESSION_V2_TTL_MS / 2 + 1;
    const remaining = Math.min(
      STAFF_SESSION_V2_TTL_MS,
      issuedAt + STAFF_SESSION_V2_MAX_TTL_MS - renewalNow,
    );
    renewable = await issueStaffSessionTokenV2(
      serviceSecret,
      verifierHash,
      renewalNow,
      remaining,
      issuedAt,
    );
    assertEquals(
      await staffSessionV2TokenMatches(renewable, serviceSecret, verifierHash, renewalNow),
      true,
    );
  }
  assertEquals(
    await staffSessionV2TokenMatches(
      renewable,
      serviceSecret,
      verifierHash,
      issuedAt + STAFF_SESSION_V2_MAX_TTL_MS + 1,
    ),
    false,
  );
  let rejectedOverCeiling = false;
  try {
    await issueStaffSessionTokenV2(
      serviceSecret,
      verifierHash,
      issuedAt + STAFF_SESSION_V2_MAX_TTL_MS + 1,
      STAFF_SESSION_V2_TTL_MS,
      issuedAt,
    );
  } catch {
    rejectedOverCeiling = true;
  }
  assertEquals(rejectedOverCeiling, true);
  assertEquals(
    await staffSessionV2TokenMatches(
      maxLifetimeToken,
      serviceSecret,
      verifierHash,
      now - 1,
    ),
    false,
  );
  assertEquals(staffSessionV2NeedsRenewal(token, now), false);
  assertEquals(
    staffSessionV2NeedsRenewal(token, now + STAFF_SESSION_V2_TTL_MS / 2 + 1),
    true,
  );
  let rejectedLongTtl = false;
  try {
    await issueStaffSessionTokenV2(
      serviceSecret,
      verifierHash,
      now,
      STAFF_SESSION_V2_MAX_TTL_MS + 1,
    );
  } catch {
    rejectedLongTtl = true;
  }
  assertEquals(rejectedLongTtl, true);
});

Deno.test("verifier cache deduplicates loads and serves cached data during its 60-second window", async () => {
  let now = 10_000;
  let loads = 0;
  let shouldFail = false;
  const load = createShortTtlCache(async () => {
    loads++;
    if (shouldFail) throw new Error("synthetic database outage");
    return "cached-verifier";
  }, STAFF_VERIFIER_CACHE_TTL_MS, () => now);
  assertEquals(await load(), "cached-verifier");
  shouldFail = true;
  now += STAFF_VERIFIER_CACHE_TTL_MS - 1;
  assertEquals(await load(), "cached-verifier");
  assertEquals(loads, 1);
  now++;
  let rejected = false;
  try {
    await load();
  } catch {
    rejected = true;
  }
  assertEquals(rejected, true);
  assertEquals(loads, 2);
});

Deno.test("v2 session renewal preserves issued-at and stops when expiry cannot advance", async () => {
  const now = 1_800_000_000_000;
  const issuedAt = now - 80 * 24 * 60 * 60 * 1000;
  const secret = "synthetic-service-secret";
  const verifierHash = "a1".repeat(32);
  const nearExpiry = await issueStaffSessionTokenV2(
    secret,
    verifierHash,
    issuedAt,
    85 * 24 * 60 * 60 * 1000,
    issuedAt,
  );
  const renewed = await renewStaffSessionTokenV2(
    nearExpiry,
    secret,
    verifierHash,
    now,
  );
  assertEquals(typeof renewed, "string");
  assertEquals(renewed!.split(".")[1], String(issuedAt));
  assertEquals(Number(renewed!.split(".")[2]), issuedAt + STAFF_SESSION_V2_MAX_TTL_MS);
  assertEquals(
    await renewStaffSessionTokenV2(renewed!, secret, verifierHash, now),
    null,
  );
});

Deno.test("staff-reply renews only verified v2 sessions", async () => {
  const now = 1_800_000_000_000;
  const issuedAt = now - 80 * 24 * 60 * 60 * 1000;
  const secret = "synthetic-service-secret";
  const verifierHash = "c2".repeat(32);
  const token = await issueStaffSessionTokenV2(
    secret,
    verifierHash,
    issuedAt,
    85 * 24 * 60 * 60 * 1000,
    issuedAt,
  );
  assertEquals(
    await renewVerifiedStaffReplySession(token, false, secret, verifierHash, now),
    null,
  );
  const renewed = await renewVerifiedStaffReplySession(
    token,
    true,
    secret,
    verifierHash,
    now,
  );
  assertEquals(typeof renewed, "string");
  assertEquals(renewed!.split(".")[1], String(issuedAt));
  assertEquals(Number(renewed!.split(".")[2]), issuedAt + STAFF_SESSION_V2_MAX_TTL_MS);
  assertEquals(
    await renewVerifiedStaffReplySession(
      await issueStaffSessionToken(secret, "synthetic-passcode", now),
      true,
      secret,
      verifierHash,
      now,
    ),
    null,
  );
});

Deno.test("staff-reply accepts shared v2 and legacy 8-hour sessions", async () => {
  const now = 1_800_000_000_000;
  const serviceSecret = "synthetic-service-secret";
  const passcode = "synthetic-passcode";
  const verifierHash = "d4".repeat(32);
  const legacy = await issueStaffSessionToken(serviceSecret, passcode, now);
  const v2 = await issueStaffSessionTokenV2(serviceSecret, verifierHash, now);
  assertEquals(
    await staffSessionTokenMatchesAny(legacy, serviceSecret, passcode, "", now),
    true,
  );
  assertEquals(
    await staffSessionTokenMatchesAny(
      v2,
      serviceSecret,
      passcode,
      verifierHash,
      now,
    ),
    true,
  );
  assertEquals(
    await staffSessionTokenMatchesAny(
      v2,
      serviceSecret,
      passcode,
      "e5".repeat(32),
      now,
    ),
    false,
  );
});

Deno.test("staff verifier parsing accepts only the supported hash record", () => {
  const verifierRecord = {
    algorithm: "pbkdf2-sha256",
    hashHex: "d4".repeat(32),
  };
  assertEquals(staffVerifierHashFromValue(verifierRecord), verifierRecord.hashHex);
  assertEquals(staffVerifierHashFromValue(JSON.stringify(verifierRecord)), verifierRecord.hashHex);
  assertEquals(staffVerifierHashFromValue({ ...verifierRecord, algorithm: "sha1" }), "");
  assertEquals(staffVerifierHashFromValue({ ...verifierRecord, hashHex: "short" }), "");
  assertEquals(staffVerifierHashFromValue("not-json"), "");
});

Deno.test("staff passcode header decodes UTF-8 and preserves legacy callers", () => {
  const bytes = new TextEncoder().encode("รหัสทดสอบ-123");
  const encoded = btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
  assertEquals(decodeStaffPasscodeHeader(encoded, null), "รหัสทดสอบ-123");
  assertEquals(
    decodeStaffPasscodeHeader(null, "legacy-test-passcode"),
    "legacy-test-passcode",
  );
  assertEquals(decodeStaffPasscodeHeader("_w", null), "");
  assertEquals(
    decodeStaffPasscodeHeader("bad+header", "fallback-must-not-be-used"),
    "",
  );
});
