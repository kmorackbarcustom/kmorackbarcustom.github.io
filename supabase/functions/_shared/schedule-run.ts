import { dateOnlyInBangkok } from "./constants.ts";

type ScheduleRpcClient = {
  rpc(name: string, args: Record<string, unknown>): PromiseLike<{ data: unknown; error: unknown }>;
};

export async function claimDailyScheduleRun(
  client: ScheduleRpcClient,
  functionName: string,
  today = dateOnlyInBangkok(),
): Promise<boolean> {
  const { data, error } = await client.rpc("claim_kmo_schedule_run", {
    p_function_name: functionName,
    p_run_date: today,
  });
  if (error) throw error;
  return data === true;
}

export async function releaseDailyScheduleRun(
  client: ScheduleRpcClient,
  functionName: string,
  today = dateOnlyInBangkok(),
): Promise<void> {
  const { error } = await client.rpc("release_kmo_schedule_run", {
    p_function_name: functionName,
    p_run_date: today,
  });
  if (error) throw error;
}
