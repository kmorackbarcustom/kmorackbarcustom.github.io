import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { dateOnlyInBangkok, isStopStatus } from "../_shared/constants.ts";
import { createServiceClient, getSettings, jsonResponse } from "../_shared/database.ts";
import { formatDateThai, formatMechanicJobLine } from "../_shared/formatters.ts";
import { shouldRunAtBangkokHour } from "../_shared/schedule.ts";
import { sendTelegramMessage } from "../_shared/telegram.ts";

type BookingRow = {
  id: string;
  job_id: string | null;
  customer_name: string | null;
  phone: string | null;
  brand: string | null;
  model: string | null;
  product: string | null;
  appointment_date: string | null;
  pickup_date: string | null;
  production_status: string | null;
  assigned_mechanic_username: string | null;
};

type OrderRow = {
  id: string;
  order_id: string | null;
  customer_name: string | null;
  brand: string | null;
  model: string | null;
  items: unknown;
  due_date: string | null;
  status: string | null;
  assigned_mechanic_username: string | null;
};

function section(title: string, rows: Array<OrderRow | BookingRow>, kind: "order" | "booking", defaultMechanic: string | null, today: string): string | null {
  if (!rows.length) return null;
  const lines = rows.slice(0, 12).map((row) => formatMechanicJobLine(kind, row, defaultMechanic, today));
  if (rows.length > lines.length) lines.push(`• ...อีก ${rows.length - lines.length} งาน`);
  return [`<b>${title}: ${rows.length} งาน</b>`, ...lines].join("\n");
}

serve(async (req) => {
  const functionName = "morning-summary";
  console.log(`[${functionName}] Starting...`);

  try {
    const scheduleGuard = shouldRunAtBangkokHour(req, 10);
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
      .select("id,job_id,customer_name,phone,brand,model,product,appointment_date,pickup_date,production_status,assigned_mechanic_username")
      .limit(1000);
    if (bookingsError) throw bookingsError;

    const { data: ordersRaw, error: ordersError } = await supabase
      .from("orders")
      .select("id,order_id,customer_name,brand,model,items,due_date,status,assigned_mechanic_username")
      .limit(1000);
    if (ordersError) throw ordersError;

    const bookings = (bookingsRaw ?? []) as BookingRow[];
    const orders = (ordersRaw ?? []) as OrderRow[];

    const overdueBookings = bookings.filter((booking) =>
      booking.appointment_date && booking.appointment_date < today && !isStopStatus(booking.production_status)
    );
    const todayBookings = bookings.filter((booking) =>
      booking.appointment_date === today && !isStopStatus(booking.production_status)
    );
    const todayDueOrders = orders.filter((order) =>
      order.due_date === today && !isStopStatus(order.status)
    );
    const overdueOrders = orders.filter((order) =>
      order.due_date && order.due_date < today && !isStopStatus(order.status)
    );
    const remainingOrders = orders.filter((order) =>
      !isStopStatus(order.status) && !overdueOrders.includes(order) && !todayDueOrders.includes(order)
    ).sort((a, b) => (a.due_date ?? "9999-12-31").localeCompare(b.due_date ?? "9999-12-31"));

    const bookingDefault = settings.booking_mechanic_default || null;
    const orderDefault = settings.order_mechanic_default || null;

    const sections = [
      section("⏰ ออเดอร์ค้างส่ง", overdueOrders, "order", orderDefault, today),
      section("📦 ออเดอร์ต้องส่งวันนี้", todayDueOrders, "order", orderDefault, today),
      section("📋 ออเดอร์ที่เหลือ", remainingOrders, "order", orderDefault, today),
      section("🔴 หน้าร้าน: ถึงวันนัดแล้ว ยังไม่เสร็จ", overdueBookings, "booking", bookingDefault, today),
      section("📅 รถนัดเข้าวันนี้", todayBookings, "booking", bookingDefault, today),
    ].filter((value): value is string => Boolean(value));
    const uniqueOrderIds = new Set([...overdueOrders, ...todayDueOrders, ...remainingOrders].map((row) => row.id));
    const uniqueBookingIds = new Set([...overdueBookings, ...todayBookings].map((row) => row.id));
    const total = new Set([
      ...Array.from(uniqueOrderIds, (id) => `order:${id}`),
      ...Array.from(uniqueBookingIds, (id) => `booking:${id}`),
    ]).size;
    const message = sections.length
      ? [`📌 <b>สรุปงานเช้า</b> (${formatDateThai(today)})`, ...sections, "═══════════════════════════", `รวมงาน: ${total} งาน`].join("\n\n")
      : "วันนี้ไม่มีงานที่ต้องติดตาม";

    const result = await sendTelegramMessage(chatId, message);
    return jsonResponse({
      sent: Boolean(result?.ok),
      overdue_bookings: overdueBookings.length,
      today_bookings: todayBookings.length,
      today_due_orders: todayDueOrders.length,
      unfinished_orders: remainingOrders.length,
      overdue_orders: overdueOrders.length,
    });
  } catch (error) {
    console.error(`[${functionName}] Error:`, error);
    const message = error instanceof Error ? error.message : String(error);
    return jsonResponse({ error: message }, 500);
  }
});
