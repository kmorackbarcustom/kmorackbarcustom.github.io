import { timingSafeEqual } from "./vendor/webhook-receiver/core/errors.ts";

const encoder = new TextEncoder();
const STAFF_SESSION_TTL_MS = 8 * 60 * 60 * 1000;
export const STAFF_SESSION_V2_TTL_MS = 30 * 24 * 60 * 60 * 1000;
export const STAFF_SESSION_V2_MAX_TTL_MS = 90 * 24 * 60 * 60 * 1000;
export const STAFF_SESSION_V2_RENEWAL_THRESHOLD_MS = STAFF_SESSION_V2_TTL_MS /
  2;
export const STAFF_VERIFIER_CACHE_TTL_MS = 60 * 1000;

export function createShortTtlCache<T>(
  loader: () => Promise<T>,
  ttlMs = STAFF_VERIFIER_CACHE_TTL_MS,
  now: () => number = Date.now,
): () => Promise<T> {
  let cached: { value: T; expiresAt: number } | null = null;
  let pending: Promise<T> | null = null;
  return async () => {
    const currentTime = now();
    if (cached && currentTime < cached.expiresAt) return cached.value;
    if (pending) return pending;
    pending = loader().then((value) => {
      cached = { value, expiresAt: now() + ttlMs };
      return value;
    }).finally(() => {
      pending = null;
    });
    return pending;
  };
}

function base64Url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

async function staffSessionSignature(
  payload: string,
  secret: string,
): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  return new Uint8Array(
    await crypto.subtle.sign("HMAC", key, encoder.encode(payload)),
  );
}

async function staffSessionSecret(
  serviceSecret: string,
  passcode: string,
): Promise<string> {
  return base64Url(
    await staffSessionSignature(
      `kmo-staff-session-v1:${passcode}`,
      serviceSecret,
    ),
  );
}

async function staffSessionV2Secret(
  serviceSecret: string,
  verifierHashHex: string,
): Promise<string> {
  if (!/^[0-9a-f]{64}$/i.test(verifierHashHex)) {
    throw new Error("Invalid staff passcode verifier hash");
  }
  return base64Url(
    await staffSessionSignature(
      `kmo-staff-session-v2:${verifierHashHex.toLowerCase()}`,
      serviceSecret,
    ),
  );
}

export async function issueStaffSessionTokenV2(
  serviceSecret: string,
  verifierHashHex: string,
  now = Date.now(),
  ttlMs = STAFF_SESSION_V2_TTL_MS,
  issuedAt = now,
): Promise<string> {
  if (
    !Number.isInteger(ttlMs) || ttlMs <= 0 ||
    ttlMs > STAFF_SESSION_V2_MAX_TTL_MS ||
    !Number.isSafeInteger(issuedAt) || issuedAt > now ||
    now > issuedAt + STAFF_SESSION_V2_MAX_TTL_MS ||
    now + ttlMs > issuedAt + STAFF_SESSION_V2_MAX_TTL_MS
  ) {
    throw new Error("Invalid staff session lifetime");
  }
  const expiresAt = now + ttlMs;
  const nonce = base64Url(crypto.getRandomValues(new Uint8Array(16)));
  const payload = `v2.${issuedAt}.${expiresAt}.${nonce}`;
  const secret = await staffSessionV2Secret(serviceSecret, verifierHashHex);
  return `${payload}.${
    base64Url(await staffSessionSignature(payload, secret))
  }`;
}

export async function staffSessionV2TokenMatches(
  token: string,
  serviceSecret: string,
  verifierHashHex: string,
  now = Date.now(),
): Promise<boolean> {
  const [version, issuedText, expiresText, nonce, signature, extra] = token.split(".");
  const issuedAt = Number(issuedText);
  const expiresAt = Number(expiresText);
  if (
    version !== "v2" || extra !== undefined ||
    !/^\d{13}$/.test(issuedText ?? "") ||
    !/^\d{13}$/.test(expiresText ?? "") ||
    !/^[A-Za-z0-9_-]{22}$/.test(nonce ?? "") ||
    !/^[A-Za-z0-9_-]{43}$/.test(signature ?? "") ||
    issuedAt > now || now > issuedAt + STAFF_SESSION_V2_MAX_TTL_MS ||
    expiresAt <= now ||
    expiresAt > issuedAt + STAFF_SESSION_V2_MAX_TTL_MS
  ) return false;
  let secret: string;
  try {
    secret = await staffSessionV2Secret(serviceSecret, verifierHashHex);
  } catch {
    return false;
  }
  const payload = `${version}.${issuedText}.${expiresText}.${nonce}`;
  const expected = await staffSessionSignature(payload, secret);
  let supplied: Uint8Array;
  try {
    const base64 = signature.replace(/-/g, "+").replace(/_/g, "/");
    supplied = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
  } catch {
    return false;
  }
  return timingSafeEqual(expected, supplied);
}

export async function staffSessionTokenMatchesAny(
  token: string,
  serviceSecret: string,
  passcode: string,
  verifierHashHex: string,
  now = Date.now(),
): Promise<boolean> {
  if (token.startsWith("v2.")) {
    return await staffSessionV2TokenMatches(
      token,
      serviceSecret,
      verifierHashHex,
      now,
    );
  }
  return await staffSessionTokenMatches(token, serviceSecret, passcode, now);
}

export function staffSessionV2NeedsRenewal(
  token: string,
  now = Date.now(),
): boolean {
  const [version, , expiresText] = token.split(".");
  const expiresAt = Number(expiresText);
  return version === "v2" && Number.isFinite(expiresAt) &&
    expiresAt - now < STAFF_SESSION_V2_RENEWAL_THRESHOLD_MS;
}

export async function renewStaffSessionTokenV2(
  token: string,
  serviceSecret: string,
  verifierHashHex: string,
  now = Date.now(),
): Promise<string | null> {
  if (!staffSessionV2NeedsRenewal(token, now)) return null;
  const issuedAt = staffSessionV2IssuedAt(token);
  const expiresAt = Number(token.split(".")[2]);
  if (issuedAt === null || !Number.isSafeInteger(expiresAt)) return null;
  const renewalTtl = Math.min(
    STAFF_SESSION_V2_TTL_MS,
    issuedAt + STAFF_SESSION_V2_MAX_TTL_MS - now,
  );
  if (renewalTtl <= 0 || now + renewalTtl <= expiresAt) return null;
  return await issueStaffSessionTokenV2(
    serviceSecret,
    verifierHashHex,
    now,
    renewalTtl,
    issuedAt,
  );
}

export async function renewVerifiedStaffReplySession(
  token: string,
  sessionValid: boolean,
  serviceSecret: string,
  verifierHashHex: string,
  now = Date.now(),
): Promise<string | null> {
  if (!sessionValid || !token.startsWith("v2.")) return null;
  return await renewStaffSessionTokenV2(
    token,
    serviceSecret,
    verifierHashHex,
    now,
  );
}

export function staffSessionV2IssuedAt(token: string): number | null {
  const [version, issuedText] = token.split(".");
  if (version !== "v2" || !/^\d{13}$/.test(issuedText ?? "")) return null;
  const issuedAt = Number(issuedText);
  return Number.isSafeInteger(issuedAt) ? issuedAt : null;
}

export function staffVerifierHashFromValue(value: unknown): string {
  try {
    const verifier = typeof value === "string" ? JSON.parse(value) : value;
    return verifier?.algorithm === "pbkdf2-sha256" &&
        typeof verifier.hashHex === "string" &&
        /^[0-9a-f]{64}$/i.test(verifier.hashHex)
      ? verifier.hashHex
      : "";
  } catch {
    return "";
  }
}

export async function issueStaffSessionToken(
  serviceSecret: string,
  passcode: string,
  now = Date.now(),
): Promise<string> {
  const expiresAt = now + STAFF_SESSION_TTL_MS;
  const nonce = base64Url(crypto.getRandomValues(new Uint8Array(16)));
  const payload = `${expiresAt}.${nonce}`;
  const secret = await staffSessionSecret(serviceSecret, passcode);
  return `${payload}.${
    base64Url(await staffSessionSignature(payload, secret))
  }`;
}

export async function staffSessionTokenMatches(
  token: string,
  serviceSecret: string,
  passcode: string,
  now = Date.now(),
): Promise<boolean> {
  const [expiresText, nonce, signature, extra] = token.split(".");
  const expiresAt = Number(expiresText);
  if (
    extra !== undefined || !/^\d{13}$/.test(expiresText ?? "") ||
    !/^[A-Za-z0-9_-]{22}$/.test(nonce ?? "") ||
    !/^[A-Za-z0-9_-]{43}$/.test(signature ?? "") ||
    expiresAt <= now || expiresAt > now + STAFF_SESSION_TTL_MS
  ) return false;

  const secret = await staffSessionSecret(serviceSecret, passcode);
  const expected = await staffSessionSignature(
    `${expiresText}.${nonce}`,
    secret,
  );
  let supplied: Uint8Array;
  try {
    const base64 = signature.replace(/-/g, "+").replace(/_/g, "/");
    supplied = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
  } catch {
    return false;
  }
  return timingSafeEqual(expected, supplied);
}

export function forwardedClientIp(request: Request): string | null {
  const ip = request.headers.get("x-forwarded-for")?.split(",", 1)[0].trim();
  return ip && ip.length <= 45 && /^[0-9a-f:.]+$/i.test(ip)
    ? ip.toLowerCase()
    : null;
}

export async function staffIpFingerprint(
  ip: string,
  passcode: string,
): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(passcode),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const digest = new Uint8Array(
    await crypto.subtle.sign("HMAC", key, encoder.encode(ip)),
  );
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

export async function staffPasscodeMatches(
  supplied: string,
  expected: string,
): Promise<boolean> {
  const [suppliedHash, expectedHash] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(supplied)),
    crypto.subtle.digest("SHA-256", encoder.encode(expected)),
  ]);
  return timingSafeEqual(
    new Uint8Array(suppliedHash),
    new Uint8Array(expectedHash),
  );
}

export function decodeStaffPasscodeHeader(
  encoded: string | null,
  legacy: string | null,
): string {
  if (encoded === null) return legacy ?? "";
  if (!/^[A-Za-z0-9_-]*$/.test(encoded) || encoded.length % 4 === 1) return "";
  try {
    const base64 = encoded.replace(/-/g, "+").replace(/_/g, "/");
    const padded = base64 + "=".repeat((4 - base64.length % 4) % 4);
    const bytes = Uint8Array.from(atob(padded), (char) => char.charCodeAt(0));
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return "";
  }
}
