import { TIME_ZONE } from "./constants.ts";
import { jsonResponse } from "./database.ts";
import { constantTimeSecretMatches } from "./kmo-secret.ts";

const DEFAULT_WINDOW_MINUTES = 119;
const MAX_WINDOW_MINUTES = 119;

export function scheduleWindowMinutes(value = Deno.env.get("KMO_SCHEDULE_WINDOW_MINUTES")): number {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1) return DEFAULT_WINDOW_MINUTES;
  return Math.min(parsed, MAX_WINDOW_MINUTES);
}

function bangkokClock(date: Date): { year: number; month: number; day: number; hour: number; minute: number } {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  return {
    year: Number(parts.find((part) => part.type === "year")?.value),
    month: Number(parts.find((part) => part.type === "month")?.value),
    day: Number(parts.find((part) => part.type === "day")?.value),
    hour: Number(parts.find((part) => part.type === "hour")?.value),
    minute: Number(parts.find((part) => part.type === "minute")?.value),
  };
}

export async function isAuthorizedForce(req: Request, expectedSecret = Deno.env.get("KMO_FORCE_SECRET")): Promise<boolean> {
  const url = new URL(req.url);
  const requested = req.headers.get("x-kmo-force") === "true" || url.searchParams.get("force") === "true";
  if (!requested) return false;
  return await constantTimeSecretMatches(req.headers.get("x-kmo-force-secret"), expectedSecret);
}

export async function shouldRunAtBangkokHour(
  req: Request,
  expectedHour: number,
  now = new Date(),
  windowMinutes = scheduleWindowMinutes(),
  forceSecret = Deno.env.get("KMO_FORCE_SECRET"),
): Promise<Response | null> {
  if (await isAuthorizedForce(req, forceSecret)) return null;

  const { year, month, day, hour: currentHour, minute: currentMinute } = bangkokClock(now);
  const boundedWindow = scheduleWindowMinutes(String(windowMinutes));
  const targetMinute = expectedHour * 60;
  const elapsedMinutes = currentHour * 60 + currentMinute - targetMinute;
  if (year > 0 && month > 0 && day > 0 && elapsedMinutes >= 0 && elapsedMinutes <= boundedWindow) return null;

  return jsonResponse({ skipped: true, reason: `outside_schedule_window_${expectedHour}`, current_bangkok_hour: currentHour, expected_bangkok_hour: expectedHour });
}
