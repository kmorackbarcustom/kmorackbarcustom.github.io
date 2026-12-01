import "../_testing/env.ts";
import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { claimDailyScheduleRun, releaseDailyScheduleRun } from "./schedule-run.ts";
import { scheduleWindowMinutes, shouldRunAtBangkokHour } from "./schedule.ts";

function request(url = "https://fake.invalid/functions/v1/scheduled") {
  return new Request(url);
}

Deno.test("schedule window handles delayed cron, Bangkok midnight, and UTC instants", async () => {
  // 03:05Z is 10:05 in Bangkok; the host timezone does not affect the result.
  for (const [instant, shouldPass] of [
    ["2026-04-02T03:00:00.000Z", true], // 10:00 Bangkok
    ["2026-04-02T03:05:00.000Z", true], // 10:05 Bangkok
    ["2026-04-02T03:59:00.000Z", true], // 10:59 Bangkok
    ["2026-04-02T04:00:00.000Z", true], // 11:00 Bangkok, 60 minutes late
    ["2026-04-02T04:59:00.000Z", true], // 11:59 Bangkok, 119 minutes late
    ["2026-04-02T05:00:00.000Z", false], // 12:00 Bangkok, outside the window
  ] as const) {
    const result = await shouldRunAtBangkokHour(request(), 10, new Date(instant));
    assertEquals(result === null, shouldPass, instant);
  }
  const midnight = await shouldRunAtBangkokHour(request(), 0, new Date("2026-04-02T17:49:00.000Z"));
  assertEquals(midnight, null);
  const outsideWindow = await shouldRunAtBangkokHour(request(), 0, new Date("2026-04-02T19:00:00.000Z"));
  assertEquals(outsideWindow?.status, 200);
  assertEquals(scheduleWindowMinutes("150"), 119);
  assertEquals(scheduleWindowMinutes("invalid"), 119);
  assertEquals(scheduleWindowMinutes("40"), 40);
});

Deno.test("force requires the configured secret and missing env fails closed", async () => {
  const url = "https://fake.invalid/functions/v1/scheduled?force=true";
  const now = new Date("2026-04-02T10:00:00.000Z");
  const rejected = await shouldRunAtBangkokHour(request(url), 10, now, 50, "fake-force-secret");
  assertEquals(rejected?.status, 200);
  const wrong = new Request(url, { headers: { "x-kmo-force-secret": "wrong" } });
  assertEquals((await shouldRunAtBangkokHour(wrong, 10, now, 50, "fake-force-secret"))?.status, 200);
  const correct = new Request(url, { headers: { "x-kmo-force-secret": "fake-force-secret" } });
  assertEquals(await shouldRunAtBangkokHour(correct, 10, now, 50, "fake-force-secret"), null);
  assertEquals((await shouldRunAtBangkokHour(correct, 10, now, 50, null))?.status, 200);
});

Deno.test("daily run claims are unique per function and Bangkok date", async () => {
  const claimed = new Set<string>();
  const client = {
    async rpc(_name: string, args: Record<string, unknown>) {
      const key = `${args.p_function_name}:${args.p_run_date}`;
      if (claimed.has(key)) return { data: false, error: null };
      claimed.add(key);
      return { data: true, error: null };
    },
  };
  assertEquals(await claimDailyScheduleRun(client, "pickup-reminder", "2026-04-02"), true);
  assertEquals(await claimDailyScheduleRun(client, "pickup-reminder", "2026-04-02"), false);
  assertEquals(await claimDailyScheduleRun(client, "daily-summary", "2026-04-02"), true);
  assertEquals(await claimDailyScheduleRun(client, "pickup-reminder", "2026-04-03"), true);
});

Deno.test("failed scheduled send releases its daily claim for a retry", async () => {
  const claimed = new Set<string>();
  const client = {
    async rpc(name: string, args: Record<string, unknown>) {
      const key = `${args.p_function_name}:${args.p_run_date}`;
      if (name === "release_kmo_schedule_run") {
        claimed.delete(key);
        return { data: null, error: null };
      }
      if (claimed.has(key)) return { data: false, error: null };
      claimed.add(key);
      return { data: true, error: null };
    },
  };
  assertEquals(await claimDailyScheduleRun(client, "daily-summary", "2026-04-02"), true);
  await releaseDailyScheduleRun(client, "daily-summary", "2026-04-02");
  assertEquals(await claimDailyScheduleRun(client, "daily-summary", "2026-04-02"), true);
});
