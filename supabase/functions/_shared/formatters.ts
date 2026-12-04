import { diffDays, isStopStatus, STATUS_LABELS, TIME_ZONE } from "./constants.ts";

type Booking = {
  job_id: string;
  customer_name: string | null;
  phone?: string | null;
  brand: string | null;
  model: string | null;
  product: string | null;
  color: string | null;
  appointment_date: string | null;
  pickup_date: string | null;
  production_status: string | null;
  line_uid?: string | null;
  assigned_mechanic_username?: string | null;
  followup_count?: number | null;
};

type Order = {
  order_id: string;
  customer_name: string | null;
  brand: string | null;
  model: string | null;
  items: unknown;
  color: string | null;
  due_date: string | null;
  status: string | null;
  assigned_mechanic_username?: string | null;
  followup_count?: number | null;
};

export function escapeHtml(value: unknown): string {
  return String(value ?? "-")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

export function formatDateThai(dateString: string | null | undefined): string {
  if (!dateString) return "-";
  return new Intl.DateTimeFormat("th-TH", {
    timeZone: TIME_ZONE,
    year: "numeric",
    month: "short",
    day: "numeric",
  }).format(new Date(`${dateString}T00:00:00+07:00`));
}

export function formatDateTimeThai(date = new Date()): string {
  return new Intl.DateTimeFormat("th-TH", {
    timeZone: TIME_ZONE,
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(date);
}

export function mechanicMention(username: string | null | undefined): string {
  const clean = String(username ?? "").replace(/^@/, "").trim();
  return clean ? `@${escapeHtml(clean)}` : "ยังไม่ระบุช่าง";
}

export function formatItems(items: unknown): string {
  if (!items) return "-";

  if (Array.isArray(items)) {
    return items.map((item) => {
      if (typeof item === "string") return item;
      if (item && typeof item === "object") {
        const value = item as Record<string, unknown>;
        return value.name ?? value.product ?? value.title ?? JSON.stringify(item);
      }
      return String(item);
    }).join(" / ");
  }

  if (typeof items === "string") {
    try {
      return formatItems(JSON.parse(items));
    } catch {
      return items;
    }
  }

  return JSON.stringify(items);
}

type MechanicJob = {
  brand: string | null;
  model: string | null;
  product?: string | null;
  pickup_date?: string | null;
  appointment_date?: string | null;
  production_status?: string | null;
  status?: string | null;
  due_date?: string | null;
  items?: unknown;
  assigned_mechanic_username?: string | null;
};

function formatMechanicDateThai(dateString: string | null | undefined): string {
  if (!dateString) return "ยังไม่กำหนดวัน";
  return new Intl.DateTimeFormat("th-TH", {
    timeZone: TIME_ZONE,
    month: "short",
    day: "numeric",
  }).format(new Date(`${dateString}T00:00:00+07:00`));
}

function formatBike(brand: string | null, model: string | null): string {
  return [brand, model].map((part) => String(part ?? "").trim()).filter(Boolean).join(" ");
}

function formatOrderItems(items: unknown): string {
  let values: unknown = items;
  if (typeof items === "string") {
    try {
      values = JSON.parse(items);
    } catch {
      values = items;
    }
  }
  if (Array.isArray(values) && values.length > 1) {
    const filtered = values.filter((item) => formatItems([item]).trim() !== "อื่นๆ / ระบุเพิ่มเติม");
    if (filtered.length) return formatItems(filtered);
  }
  const formatted = formatItems(items);
  return formatted;
}

function formatBookingItems(product: string | null | undefined): string {
  const items = String(product ?? "")
    .split(/\r?\n/)
    .map((item) => item.trim().replace(/^-+\s*/, ""))
    .filter(Boolean);
  return items.length ? items.join(", ") : "-";
}

/** Shared one-line mechanic-facing job summary for Telegram group messages. */
export function formatMechanicJobLine(
  kind: "booking" | "order",
  row: MechanicJob,
  defaultMechanic?: string | null,
  today?: string,
): string {
  const isBooking = kind === "booking";
  const job = row;
  const date = isBooking ? job.pickup_date || job.appointment_date : job.due_date;
  const status = isBooking ? job.production_status : job.status;
  const bike = formatBike(job.brand, job.model);
  const items = isBooking ? formatBookingItems(job.product) : formatOrderItems(job.items);
  const verb = isBooking ? "จบ" : "ส่ง";
  const dayText = date ? `${verb} ${formatMechanicDateThai(date)}` : "ยังไม่กำหนดวัน";
  const overdue = date && !isStopStatus(status) ? diffDays(date, today) : 0;
  const overdueText = overdue > 0 ? ` (เลย ${overdue} วัน)` : "";
  const mechanic = String(row.assigned_mechanic_username ?? "").trim() || defaultMechanic;
  return `• ${bike ? `${escapeHtml(bike)} — ` : ""}${escapeHtml(items)} · ${dayText}${overdueText} · ${mechanicMention(mechanic)}`;
}

function formatStatus(status: string | null): string {
  const value = String(status ?? "");
  return escapeHtml(STATUS_LABELS[value] ?? (value || "-"));
}

function followupDateText(date: string | null, verb: "ส่ง" | "จบ"): string {
  if (!date) return `${verb} ยังไม่กำหนดวัน`;
  const delta = diffDays(date);
  const relative = delta > 0 ? `เลย ${delta} วัน` : delta === 0 ? "วันนี้" : `อีก ${Math.abs(delta)} วัน`;
  return `${verb} ${formatMechanicDateThai(date)} (${relative})`;
}

export function formatBookingFollowup(booking: Booking): string {
  const bike = formatBike(booking.brand, booking.model);
  return [
    `🏍️ ${bike ? escapeHtml(bike) : ""}`,
    `🔧 ${escapeHtml(formatBookingItems(booking.product))}`,
    `📅 ต้อง${followupDateText(booking.pickup_date || booking.appointment_date, "จบ")}`,
    `👷 ${mechanicMention(booking.assigned_mechanic_username)} · ตอนนี้: ${formatStatus(booking.production_status)}`,
    "❓ ถึงไหนแล้ว? กดปุ่มด้านล่าง",
  ].join("\n");
}

export function formatOrderFollowup(order: Order): string {
  const bike = formatBike(order.brand, order.model);
  return [
    `🏍️ ${bike ? escapeHtml(bike) : ""}`,
    `🔧 ${escapeHtml(formatOrderItems(order.items))}`,
    `📅 ต้อง${followupDateText(order.due_date, "ส่ง")}`,
    `👷 ${mechanicMention(order.assigned_mechanic_username)} · ตอนนี้: ${formatStatus(order.status)}`,
    "❓ ถึงไหนแล้ว? กดปุ่มด้านล่าง",
  ].join("\n");
}

export function formatPickupReminder(booking: Booking, reminderDate: string): string {
  return [
    `📢 <b>พรุ่งนี้ลูกค้านัดรับรถ</b> (${formatDateThai(reminderDate)})`,
    "",
    formatMechanicJobLine("booking", booking),
    `🔧 สถานะ: ${formatStatus(booking.production_status)}`,
    "",
    "✅ เตรียมรถให้พร้อม",
  ].join("\n");
}

export function formatAppointmentReminderLine(booking: Booking): string {
  return [
    "แจ้งเตือนจาก KMO Rack Bar Custom",
    `พรุ่งนี้มีนัดเข้าร้านวันที่ ${formatDateThai(booking.appointment_date)} ครับ`,
    `รถ: ${escapeHtml(booking.brand)} ${escapeHtml(booking.model)}`,
    `งาน: ${escapeHtml(booking.product)}`,
    "ถ้าต้องเลื่อนนัด รบกวนทัก LINE หรือโทรแจ้งร้านล่วงหน้าครับ",
  ].join("\n");
}

export function formatAppointmentReminderStaffTelegram(booking: Booking, reminderDate: string): string {
  return [
    `📢 <b>พรุ่งนี้ลูกค้านัดเข้าร้าน</b> (${formatDateThai(reminderDate)})`,
    "",
    `👤 ลูกค้า: ${escapeHtml(booking.customer_name)}`,
    `📞 เบอร์: ${escapeHtml(booking.phone)}`,
    formatMechanicJobLine("booking", booking),
    "",
    "☎️ โทรยืนยันคิวกับลูกค้า",
  ].join("\n");
}
