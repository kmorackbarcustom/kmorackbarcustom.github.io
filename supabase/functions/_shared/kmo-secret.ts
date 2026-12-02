import { timingSafeEqual } from "./vendor/webhook-receiver/core/errors.ts";

async function matchesSecret(supplied: string | null, expected: string | null | undefined): Promise<boolean> {
  if (!supplied || !expected) return false;
  const encoder = new TextEncoder();
  const [suppliedHash, expectedHash] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(supplied)),
    crypto.subtle.digest("SHA-256", encoder.encode(expected)),
  ]);
  return timingSafeEqual(new Uint8Array(suppliedHash), new Uint8Array(expectedHash));
}

export function constantTimeSecretMatches(supplied: string | null, expected: string | null | undefined): Promise<boolean> {
  return matchesSecret(supplied, expected);
}
