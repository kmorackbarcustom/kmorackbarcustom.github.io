import "../_testing/env.ts";
import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { dateOnlyInBangkok, addDays } from "../_shared/constants.ts";
import { handler } from "./index.ts";

type FakeBooking = Record<string, unknown>;
type FakeState = {
  bookings: FakeBooking[];
  claimed: boolean;
  claimCalls: number;
  releaseCalls: number;
};

function setup(bookings: FakeBooking[]) {
  const state: FakeState = { bookings, claimed: false, claimCalls: 0, releaseCalls: 0 };
  globalThis.__fakeSupabaseFactory = () => ({
    from(table: string) {
      const filters: Record<string, unknown> = {};
      const query = {
        select() { return query; },
        eq(key: string, value: unknown) { filters[key] = value; return query; },
        limit() { return query; },
        then(resolve: (value: { data: FakeBooking[]; error: null }) => unknown) {
          const data = table === "system_settings"
            ? [{ key: "telegram_group_chat_id", value: "fake-chat" }]
            : state.bookings.filter((row) => Object.entries(filters).every(([key, value]) => row[key] === value));
          return Promise.resolve(resolve({ data, error: null }));
        },
      };
      return query;
    },
    async rpc(name: string) {
      if (name === "claim_kmo_schedule_run") {
        state.claimCalls++;
        if (state.claimed) return { data: false, error: null };
        state.claimed = true;
        return { data: true, error: null };
      }
      if (name === "release_kmo_schedule_run") {
        state.releaseCalls++;
        state.claimed = false;
        return { data: null, error: null };
      }
      throw new Error(`Unexpected RPC ${name}`);
    },
  });
  return state;
}

function booking(jobId: string): FakeBooking {
  return {
    job_id: jobId, customer_name: "Test Customer", phone: "fake", brand: "Honda", model: "ADV",
    product: "Service", pickup_date: addDays(dateOnlyInBangkok(), 1), production_status: "รอเริ่มงาน",
    assigned_mechanic_username: null,
  };
}

function mockTelegram(failFromCall: number) {
  let calls = 0;
  globalThis.fetch = (async () => {
    calls++;
    return calls >= failFromCall && calls < failFromCall + 3
      ? Response.json({ ok: false, description: "fake failure" }, { status: 500 })
      : Response.json({ ok: true, result: { message_id: calls } });
  }) as typeof fetch;
}

function forcedRequest() {
  return new Request("https://fake.invalid/functions/v1/pickup-reminder?force=true", {
    headers: { "x-kmo-force": "true", "x-kmo-force-secret": "fake-force-secret" },
  });
}

Deno.test("pickup-reminder keeps claim after partial delivery and releases before first success", async () => {
  const originalError = console.error;
  console.error = () => {};
  try {
    const partiallySent = setup([booking("A"), booking("B")]);
    mockTelegram(2);
    const partialResponse = await handler(forcedRequest());
    assertEquals(partialResponse.status, 500);
    assertEquals([partiallySent.claimCalls, partiallySent.releaseCalls, partiallySent.claimed], [1, 0, true]);

    const failedBeforeFirst = setup([booking("C"), booking("D")]);
    mockTelegram(1);
    const firstFailureResponse = await handler(forcedRequest());
    assertEquals(firstFailureResponse.status, 500);
    assertEquals([failedBeforeFirst.claimCalls, failedBeforeFirst.releaseCalls, failedBeforeFirst.claimed], [1, 1, false]);
  } finally {
    console.error = originalError;
  }
});
