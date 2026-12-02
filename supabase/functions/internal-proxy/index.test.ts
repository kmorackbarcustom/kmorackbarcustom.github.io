import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { handleInternalProxy } from "./index.ts";
import {
  issueStaffSessionTokenV2,
  STAFF_SESSION_V2_MAX_TTL_MS,
} from "../_shared/staff-auth.ts";

const serviceRoleKey = "synthetic-service-role-key";
const verifier = {
  algorithm: "pbkdf2-sha256" as const,
  iterations: 100_000,
  saltHex: "a1".repeat(16),
  hashHex: "b2".repeat(32),
};

function deps() {
  return {
    serviceRoleKey: () => serviceRoleKey,
    verifier: async () => verifier,
    passcodeMatches: async (input: string | null) =>
      input === "local-test-passcode",
  };
}

function setTestEnvironment() {
  Deno.env.set("SUPABASE_URL", "https://local.supabase.test");
  Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", serviceRoleKey);
}

function request(path: string, headers: HeadersInit = {}, method = "GET") {
  return new Request(`https://local.test/functions/v1/internal-proxy/${path}`, {
    method,
    headers,
  });
}

Deno.test("internal proxy issues v2 only for the legacy passcode and never forwards auth/session", async () => {
  setTestEnvironment();
  const originalFetch = globalThis.fetch;
  let forwarded = 0;
  globalThis.fetch = async () => {
    forwarded++;
    return new Response("unexpected");
  };
  const response = await handleInternalProxy(
    request("auth/session", { "x-staff-key": "local-test-passcode" }, "POST"),
    deps(),
  );
  const body = await response.json();
  assertEquals(response.status, 200);
  assertEquals(body.ok, true);
  assertEquals(body.session.startsWith("v2."), true);
  assertEquals(response.headers.get("x-staff-session"), body.session);
  assertEquals(Date.parse(body.expires_at), Number(body.session.split(".")[2]));
  assertEquals(forwarded, 0);

  const denied = await handleInternalProxy(
    request("auth/session", { "x-staff-key": "wrong-passcode" }, "POST"),
    deps(),
  );
  assertEquals(denied.status, 401);
  assertEquals(await denied.text(), '{"error":"Unauthorized"}');
  globalThis.fetch = originalFetch;
});

Deno.test("internal proxy accepts legacy key and valid v2 session, rejects invalid session uniformly", async () => {
  setTestEnvironment();
  const originalFetch = globalThis.fetch;
  const forwarded: string[] = [];
  globalThis.fetch = async (input) => {
    forwarded.push(String(input));
    return new Response("[]", {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  };
  const legacy = await handleInternalProxy(
    request("orders", { "x-staff-key": "local-test-passcode" }),
    deps(),
  );
  assertEquals(legacy.status, 200);

  const valid = await issueStaffSessionTokenV2(
    serviceRoleKey,
    verifier.hashHex,
  );
  const session = await handleInternalProxy(
    request("orders", { "x-staff-session": valid }),
    deps(),
  );
  assertEquals(session.status, 200);
  assertEquals(forwarded.length, 2);

  const wrongVerifier = await issueStaffSessionTokenV2(
    serviceRoleKey,
    "c3".repeat(32),
  );
  const rejectedSession = await handleInternalProxy(
    request("orders", { "x-staff-session": wrongVerifier }),
    deps(),
  );
  const rejectedKey = await handleInternalProxy(
    request("orders", { "x-staff-key": "wrong-passcode" }),
    deps(),
  );
  assertEquals(rejectedSession.status, 401);
  assertEquals(await rejectedSession.text(), await rejectedKey.text());
  assertEquals(forwarded.length, 2);
  globalThis.fetch = originalFetch;
});

Deno.test("internal proxy rejects missing auth without loading the verifier", async () => {
  let verifierLoads = 0;
  const response = await handleInternalProxy(request("orders"), {
    ...deps(),
    verifier: async () => {
      verifierLoads++;
      return verifier;
    },
  });
  assertEquals(response.status, 401);
  assertEquals(verifierLoads, 0);
});

Deno.test("internal proxy renews near-expiry sessions and exposes the session header in CORS", async () => {
  setTestEnvironment();
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response("[]");
  const nearExpiry = await issueStaffSessionTokenV2(
    serviceRoleKey,
    verifier.hashHex,
    Date.now() - 25 * 24 * 60 * 60 * 1000,
  );
  const response = await handleInternalProxy(
    request("orders", { "x-staff-session": nearExpiry }),
    deps(),
  );
  assertEquals(response.status, 200);
  const renewedToken = response.headers.get("x-staff-session")!;
  assertEquals(renewedToken.startsWith("v2."), true);
  assertEquals(renewedToken.split(".")[1], nearExpiry.split(".")[1]);
  assertEquals(Number(renewedToken.split(".")[2]) > Number(nearExpiry.split(".")[2]), true);
  assertEquals(
    Number(renewedToken.split(".")[2]) <=
      Number(renewedToken.split(".")[1]) + STAFF_SESSION_V2_MAX_TTL_MS,
    true,
  );
  assertEquals(
    response.headers.get("Access-Control-Expose-Headers"),
    "x-staff-session",
  );
  const options = await handleInternalProxy(
    request("orders", {}, "OPTIONS"),
    deps(),
  );
  assertEquals(
    options.headers.get("Access-Control-Allow-Headers")?.includes(
      "x-staff-session",
    ),
    true,
  );
  globalThis.fetch = originalFetch;
});

Deno.test("internal proxy does not attach a renewed session to failed backend responses", async () => {
  setTestEnvironment();
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response("forbidden", { status: 403 });
  const nearExpiry = await issueStaffSessionTokenV2(
    serviceRoleKey,
    verifier.hashHex,
    Date.now() - 25 * 24 * 60 * 60 * 1000,
  );
  const response = await handleInternalProxy(
    request("orders", { "x-staff-session": nearExpiry }),
    deps(),
  );
  assertEquals(response.status, 403);
  assertEquals(response.headers.has("x-staff-session"), false);
  globalThis.fetch = originalFetch;
});

Deno.test("internal proxy preserves null-body statuses and response bodies", async () => {
  setTestEnvironment();
  const originalFetch = globalThis.fetch;
  try {
    for (
      const auth of [
        { "x-staff-key": "local-test-passcode" },
        {
          "x-staff-session": await issueStaffSessionTokenV2(
            serviceRoleKey,
            verifier.hashHex,
            Date.now() - 25 * 24 * 60 * 60 * 1000,
          ),
        },
      ]
    ) {
      for (const status of [204, 205, 304]) {
        globalThis.fetch = async () => new Response(null, { status });
        const response = await handleInternalProxy(
          request("orders", auth, "PATCH"),
          deps(),
        );
        assertEquals(response.status, status);
        assertEquals(response.body, null);
        if (status === 204 && "x-staff-session" in auth) {
          assertEquals(response.headers.has("x-staff-session"), true);
        }
      }

      for (
        const [status, body] of [[200, "ok"], [400, "bad request"], [
          500,
          "server error",
        ]] as const
      ) {
        globalThis.fetch = async () => new Response(body, { status });
        const response = await handleInternalProxy(
          request("orders", auth, "PATCH"),
          deps(),
        );
        assertEquals(response.status, status);
        assertEquals(await response.text(), body);
      }
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});
