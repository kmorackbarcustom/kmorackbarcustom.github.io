import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createServiceClient, requiredEnv } from "../_shared/database.ts";
import {
  issueStaffSessionTokenV2,
  STAFF_SESSION_V2_MAX_TTL_MS,
  STAFF_SESSION_V2_TTL_MS,
  staffSessionV2IssuedAt,
  staffSessionV2NeedsRenewal,
  staffSessionV2TokenMatches,
} from "../_shared/staff-auth.ts";

const ALLOWED_ORIGIN = "https://kmorackbarcustom.github.io";

const corsHeaders = {
  "Access-Control-Allow-Origin": ALLOWED_ORIGIN,
  "Access-Control-Allow-Headers":
    "authorization, apikey, content-type, x-staff-key, x-staff-session, prefer, accept",
  "Access-Control-Expose-Headers": "x-staff-session",
  "Access-Control-Allow-Methods": "POST, GET, OPTIONS, PUT, DELETE, PATCH",
};

// 🔒 LOCKED (CEO instruction 2026-08-28): this allowlist gates service_role access for the whole
// shop. Do NOT add/remove/reorder entries, and do not widen a path's HTTP methods (see
// isPathAllowed's GET-only carve-out for system_settings below), without asking the CEO first and
// laying out the pros/cons/blast-radius. This is the exact policy that silently locked staff out
// for 2 days (2026-08-26 → 08-28, see commits fdf6ff9/35582f5) — next time, ask before touching it.
const allowedPaths = [
  "orders",
  "bookings",
  "vehicle_intake_forms",
  "shop_faqs",
  "products",
  "rpc/update_order_status",
  "rpc/update_shopee_deadline",
  "rpc/get_schedule_health",
  "rpc/match_and_link_uid",
  "rpc/update_shop_config_setting",
];

type StaffPasscodeVerifier = {
  algorithm: "pbkdf2-sha256";
  iterations: number;
  saltHex: string;
  hashHex: string;
};
// ponytail: this is a PBKDF2 hash, one-way — if you rotate system_settings.staff_passcode_verifier,
// the plaintext passcode CANNOT be recovered afterward. Update D:\AI-Workspace\.secrets\keys.txt
// (KMO_STAFF_PASSCODE — also gates the separate staff-reply function's STAFF_PASSCODE secret, keep
// both in sync) with the new value FIRST, or staff get locked out of admin-shop-config/
// AdminOrderDashboard/bookingdashboard/vehicle-intake like 2026-08-26 → 2026-08-28.
const VERIFIER_SETTING_KEY = "staff_passcode_verifier";

function hexToBytes(hex: string): Uint8Array {
  if (!/^[0-9a-f]+$/i.test(hex) || hex.length % 2 !== 0) {
    throw new Error("Invalid staff passcode verifier hex");
  }
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

function parseVerifier(raw: unknown): StaffPasscodeVerifier {
  if (typeof raw !== "string") throw new Error("Staff passcode verifier is missing");
  const parsed = JSON.parse(raw) as Partial<StaffPasscodeVerifier>;
  if (
    parsed.algorithm !== "pbkdf2-sha256" ||
    !Number.isInteger(parsed.iterations) ||
    (parsed.iterations ?? 0) < 100000 ||
    typeof parsed.saltHex !== "string" ||
    typeof parsed.hashHex !== "string"
  ) {
    throw new Error("Staff passcode verifier is invalid");
  }
  hexToBytes(parsed.saltHex);
  const expectedHash = hexToBytes(parsed.hashHex);
  if (expectedHash.length !== 32) throw new Error("Staff passcode verifier hash length is invalid");
  return parsed as StaffPasscodeVerifier;
}

async function loadStaffPasscodeVerifier(): Promise<StaffPasscodeVerifier> {
  // Read the current hash each time so verifier changes revoke v2 sessions immediately.
  const supabase = createServiceClient();
  const { data, error } = await supabase
    .from("system_settings")
    .select("value")
    .eq("key", VERIFIER_SETTING_KEY)
    .maybeSingle();

  if (error) throw new Error(`Failed to load staff passcode verifier: ${error.message}`);
  return parseVerifier(data?.value);
}

async function isValidStaffPasscode(
  input: string | null,
  verifier?: StaffPasscodeVerifier,
): Promise<boolean> {
  if (!input) return false;
  const activeVerifier = verifier ?? await loadStaffPasscodeVerifier();
  const keyMaterial = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(input),
    "PBKDF2",
    false,
    ["deriveBits"],
  );
  const derived = new Uint8Array(
    await crypto.subtle.deriveBits(
      {
        name: "PBKDF2",
        hash: "SHA-256",
        salt: hexToBytes(activeVerifier.saltHex).buffer as ArrayBuffer,
        iterations: activeVerifier.iterations,
      },
      keyMaterial,
      256,
    ),
  );
  return constantTimeEqual(derived, hexToBytes(activeVerifier.hashHex));
}

function unauthorized(): Response {
  return new Response(JSON.stringify({ error: "Unauthorized" }), {
    status: 401,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

function attachSession(response: Response, token: string | null): Response {
  if (!token) return response;
  const headers = new Headers(response.headers);
  headers.set("x-staff-session", token);
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function isPathAllowed(path: string, method: string): boolean {
  const cleanPath = path.split("?")[0].replace(/\/$/, "");
  if (allowedPaths.includes(cleanPath)) return true;
  if (cleanPath.startsWith("storage/v1/object/vehicle-intake-images")) return true;
  if (cleanPath.startsWith("storage/v1/object/product-images")) return true;
  if (cleanPath.startsWith("storage/v1/object/booking-images")) return true;
  // ponytail: read-only. system_settings also holds staff_passcode_verifier and other rows this
  // page has no business touching — writes MUST stay routed through rpc/update_shop_config_setting
  // (security definer, 6-key allowlist). Do not add PATCH/POST/DELETE here.
  if (cleanPath === "system_settings" && method === "GET") return true;
  return false;
}
type InternalProxyDependencies = {
  serviceRoleKey: () => string;
  verifier: () => Promise<StaffPasscodeVerifier>;
  passcodeMatches: (
    input: string | null,
    verifier: StaffPasscodeVerifier,
  ) => Promise<boolean>;
};

export async function handleInternalProxy(
  req: Request,
  overrides: Partial<InternalProxyDependencies> = {},
): Promise<Response> {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  try {
    const deps: InternalProxyDependencies = {
      serviceRoleKey: () => requiredEnv("SUPABASE_SERVICE_ROLE_KEY"),
      verifier: loadStaffPasscodeVerifier,
      passcodeMatches: isValidStaffPasscode,
      ...overrides,
    };
    const url = new URL(req.url);
    const path = url.pathname.replace(/^\/(functions\/v1\/)?internal-proxy\//, "");
    const verifier = await deps.verifier();
    const suppliedSession = req.headers.get("x-staff-session");
    const suppliedKey = req.headers.get("x-staff-key");
    const isSessionAuth = Boolean(suppliedSession);
    if (isSessionAuth) {
      if (
        !await staffSessionV2TokenMatches(
          suppliedSession!,
          deps.serviceRoleKey(),
          verifier.hashHex,
        )
      ) {
        return unauthorized();
      }
    } else if (!(await deps.passcodeMatches(suppliedKey, verifier))) {
      return unauthorized();
    }

    if (path === "auth/session") {
      if (req.method !== "POST" || isSessionAuth) return unauthorized();
      const serviceRoleKey = deps.serviceRoleKey();
      const session = await issueStaffSessionTokenV2(
        serviceRoleKey,
        verifier.hashHex,
      );
      const expiresAt = Number(session.split(".")[1]);
      return attachSession(
        new Response(
          JSON.stringify({
            ok: true,
            session,
            expires_at: new Date(expiresAt).toISOString(),
          }),
          {
            status: 200,
            headers: {
              ...corsHeaders,
              "Content-Type": "application/json; charset=utf-8",
              "Cache-Control": "no-store",
            },
          },
        ),
        session,
      );
    }

    if (!isPathAllowed(path, req.method)) {
      return new Response(
        JSON.stringify({ error: `Forbidden: Path '${path}' is not allowed by policy` }),
        { status: 403, headers: { ...corsHeaders, "Content-Type": "application/json" } },
      );
    }

    const supabaseUrl = requiredEnv("SUPABASE_URL").replace(/\/$/, "");
    const serviceRoleKey = requiredEnv("SUPABASE_SERVICE_ROLE_KEY");
    const targetUrl = path.startsWith("storage/")
      ? `${supabaseUrl}/${path}${url.search}`
      : `${supabaseUrl}/rest/v1/${path}${url.search}`;

    console.log(`[internal-proxy] ${req.method} -> ${targetUrl}`);
    const headers = new Headers();
    for (const [key, value] of req.headers.entries()) {
      const k = key.toLowerCase();
      if (["content-type", "prefer", "accept", "range"].includes(k)) headers.set(key, value);
    }
    headers.set("apikey", serviceRoleKey);
    headers.set("Authorization", `Bearer ${serviceRoleKey}`);

    let body: BodyInit | undefined;
    if (!["GET", "HEAD", "OPTIONS"].includes(req.method)) body = await req.blob();

    const backendRes = await fetch(targetUrl, { method: req.method, headers, body });
    const responseBody = await backendRes.blob();
    const resHeaders = new Headers(corsHeaders);
    for (const [key, value] of backendRes.headers.entries()) {
      const k = key.toLowerCase();
      if (!["access-control-allow-origin", "content-encoding", "transfer-encoding"].includes(k)) {
        resHeaders.set(key, value);
      }
    }

    const response = new Response(responseBody, {
      status: backendRes.status,
      statusText: backendRes.statusText,
      headers: resHeaders,
    });
    const renewalNow = Date.now();
    const issuedAt = isSessionAuth
      ? staffSessionV2IssuedAt(suppliedSession!)
      : null;
    const renewalTtl = issuedAt === null
      ? 0
      : Math.min(
        STAFF_SESSION_V2_TTL_MS,
        issuedAt + STAFF_SESSION_V2_MAX_TTL_MS - renewalNow,
      );
    const renewedSession = isSessionAuth && issuedAt !== null &&
        renewalTtl > 0 && staffSessionV2NeedsRenewal(suppliedSession!, renewalNow)
      ? await issueStaffSessionTokenV2(
        deps.serviceRoleKey(),
        verifier.hashHex,
        renewalNow,
        renewalTtl,
        issuedAt,
      )
      : null;
    return attachSession(response, renewedSession);
  } catch (error) {
    console.error("[internal-proxy] failure:", error);
    return new Response(
      JSON.stringify({ error: "Internal proxy unavailable" }),
      { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } },
    );
  }
}

if (import.meta.main) serve((req) => handleInternalProxy(req));
