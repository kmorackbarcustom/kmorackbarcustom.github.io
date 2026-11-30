import "../_testing/env.ts";
import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { claimDailyScheduleRun } from "./schedule-run.ts";
import { scheduleWindowMinutes, shouldRunAtBangkokHour } from "./schedule.ts";

function request(url = "https://fake.invalid/functions/v1/scheduled") {
  return new Request(url);
}

Deno.test("schedule window handles delayed cron, Bangkok midnight, and UTC instants", async () => {
  // 03:05Z is 10:05 in Bangkok; the host timezone does not affect the result.
  for (const [minute, shouldPass] of [[5, true], [20, true], [49, true], [50, false], [51, false]] as const) {
    const instant = new Date(`2026-04-02T03:${String(minute).padStart(2, "0")}:00.000Z`);
    const result = await shouldRunAtBangkokHour(request(), 10, instant);
    assertEquals(result === null, shouldPass, `minute ${minute}`);
  }
  const midnight = await shouldRunAtBangkokHour(request(), 0, new Date("2026-04-02T17:49:00.000Z"));
  assertEquals(midnight, null);
  const nextMinute = await shouldRunAtBangkokHour(request(), 0, new Date("2026-04-02T17:50:00.000Z"));
  assertEquals(nextMinute?.status, 200);
  assertEquals(scheduleWindowMinutes("80"), 55);
  assertEquals(scheduleWindowMinutes("invalid"), 50);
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
