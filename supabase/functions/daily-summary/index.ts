import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { dateOnlyInBangkok, isStopStatus } from "../_shared/constants.ts";
import { createServiceClient, getSettings, jsonResponse } from "../_shared/database.ts";
import { formatDateThai, formatMechanicJobLine } from "../_shared/formatters.ts";
import { shouldRunAtBangkokHour } from "../_shared/schedule.ts";
import { sendTelegramMessage } from "../_shared/telegram.ts";

type BookingSummaryRow = {
  id: string;
  job_id: string;
  customer_name: string | null;
  brand: string | null;
  model: string | null;
  product: string | null;
  appointment_date: string | null;
  pickup_date: string | null;
  production_status: string | null;
  assigned_mechanic_username: string | null;
  updated_at: string | null;
};

type OrderSummaryRow = {
  id: string;
  order_id: string;
  customer_name: string | null;
  brand: string | null;
  model: string | null;
  items: unknown;
  due_date: string | null;
  status: string | null;
  assigned_mechanic_username: string | null;
  updated_at: string | null;
};

function section(title: string, rows: Array<OrderSummaryRow | BookingSummaryRow>, kind: "order" | "booking", defaultMechanic: string | null, today: string): string {
  const lines = rows.slice(0, 20).map((row) => formatMechanicJobLine(kind, row, defaultMechanic, today));
  if (rows.length > lines.length) lines.push(`• ...อีก ${rows.length - lines.length} งาน`);
  return [`${title}: ${rows.length} งาน`, lines.join("\n") || "• ไม่มี"].join("\n");
}

serve(async (req) => {
  const functionName = "daily-summary";
  console.log(`[${functionName}] Starting...`);

  try {
    const scheduleGuard = shouldRunAtBangkokHour(req, 19);
    if (scheduleGuard) return scheduleGuard;

    const supabase = createServiceClient();
    const settings = await getSettings(supabase);
    const chatId = settings.telegram_group_chat_id;
    if (!chatId) {
      return jsonResponse({ error: "telegram_group_chat_id is not configured" }, 400);
    }

    const today = dateOnlyInBangkok();
    const { data: bookingsRaw, error: bookingsError } = await supabase
      .from("bookings")
      .select("id,job_id,customer_name,brand,model,product,appointment_date,pickup_date,production_status,assigned_mechanic_username,updated_at")
      .limit(500);
    if (bookingsError) throw bookingsError;

    const { data: ordersRaw, error: ordersError } = await supabase
      .from("orders")
      .select("id,order_id,customer_name,brand,model,items,due_date,status,assigned_mechanic_username,updated_at")
      .limit(500);
    if (ordersError) throw ordersError;

    const bookings = (bookingsRaw ?? []) as BookingSummaryRow[];
    const orders = (ordersRaw ?? []) as OrderSummaryRow[];

    const overdueBookings = bookings.filter((booking) =>
      booking.appointment_date && booking.appointment_date < today && !isStopStatus(booking.production_status)
    );
    const activeBookings = bookings.filter((booking) =>
      booking.production_status === "กำลังทำ" && !overdueBookings.includes(booking)
    );
    const doneBookingsToday = bookings.filter((booking) =>
      String(booking.production_status ?? "").includes("เสร็จ") && String(booking.updated_at ?? "").slice(0, 10) === today
    );

    const overdueOrders = orders.filter((order) =>
      order.due_date && order.due_date < today && !isStopStatus(order.status)
    );
    const activeOrders = orders.filter((order) =>
      ["in_progress", "กำลังผลิต"].includes(String(order.status ?? "")) && !overdueOrders.includes(order)
    );
    const doneOrdersToday = orders.filter((order) =>
      ["done", "completed", "เสร็จแล้ว"].includes(String(order.status ?? "")) &&
      String(order.updated_at ?? "").slice(0, 10) === today
    );

    const bookingActive = new Set([...overdueBookings, ...activeBookings].map((row) => row.id));
    const orderActive = new Set([...overdueOrders, ...activeOrders].map((row) => row.id));
    const bookingDone = new Set(doneBookingsToday.map((row) => row.id));
    const orderDone = new Set(doneOrdersToday.map((row) => row.id));

    const message = [
      `📊 <b>สรุปงานประจำวัน</b> (${formatDateThai(today)})`,
      "",
      section("🔧 งานหน้าร้าน · 🔴 ถึงวันนัดแล้ว ยังไม่เสร็จ", overdueBookings, "booking", settings.booking_mechanic_default || null, today),
      "",
      section("🔧 งานหน้าร้าน · 🟡 กำลังทำ", activeBookings, "booking", settings.booking_mechanic_default || null, today),
      "",
      section("🔧 งานหน้าร้าน · ✅ เสร็จวันนี้", doneBookingsToday, "booking", settings.booking_mechanic_default || null, today),
      "",
      section("📋 งานออเดอร์ · 🔴 ค้าง", overdueOrders, "order", settings.order_mechanic_default || null, today),
      "",
      section("📋 งานออเดอร์ · 🟡 กำลังทำ", activeOrders, "order", settings.order_mechanic_default || null, today),
      "",
      section("📋 งานออเดอร์ · ✅ เสร็จวันนี้", doneOrdersToday, "order", settings.order_mechanic_default || null, today),
      "",
      "═══════════════════════════",
      "📈 <b>สรุปรวม</b>",
      `• งานทั้งหมดที่ Active: ${new Set([...Array.from(bookingActive, (id) => `booking:${id}`), ...Array.from(orderActive, (id) => `order:${id}`)]).size} งาน`,
      `• เสร็จวันนี้: ${new Set([...Array.from(bookingDone, (id) => `booking:${id}`), ...Array.from(orderDone, (id) => `order:${id}`)]).size} งาน`,
      `• ค้างรวม: ${new Set([...overdueBookings.map((row) => `booking:${row.id}`), ...overdueOrders.map((row) => `order:${row.id}`)]).size} งาน`,
    ].join("\n");

    const result = await sendTelegramMessage(chatId, message);
    return jsonResponse({ sent: Boolean(result?.ok), overdue: overdueBookings.length + overdueOrders.length });
  } catch (error) {
    console.error(`[${functionName}] Error:`, error);
    const message = error instanceof Error ? error.message : String(error);
    return jsonResponse({ error: message }, 500);
  }
});
