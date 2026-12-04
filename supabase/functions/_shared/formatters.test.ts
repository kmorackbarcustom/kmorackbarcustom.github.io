import {
  formatAppointmentReminderLine,
  formatAppointmentReminderStaffTelegram,
  formatBookingFollowup,
  formatItems,
  formatMechanicJobLine,
  formatOrderFollowup,
  formatPickupReminder,
} from "./formatters.ts";

const booking = {
  job_id: "JOB-SECRET-123",
  customer_name: "Nok",
  phone: "0812345678",
  brand: " Honda ",
  model: "CRF300L",
  product: "- แคชบาร์\n- ไฟสปอร์ตไลท์",
  color: null,
  appointment_date: "2026-12-05",
  pickup_date: "2026-12-08",
  production_status: "booking_doing",
  line_uid: "LINE-SECRET",
  assigned_mechanic_username: "ballkmo",
};

const order = {
  order_id: "ORDER-SECRET-456",
  customer_name: "Nok",
  brand: "Honda",
  model: "CRF300L",
  items: ["แคชบาร์ท้าย", "อื่นๆ / ระบุเพิ่มเติม"],
  color: null,
  due_date: "2026-12-01",
  status: "in_progress",
  assigned_mechanic_username: "ballkmo",
};

Deno.test("group formatter outputs omit identifiers and include a mechanic mention", () => {
  const outputs = [
    formatMechanicJobLine("booking", booking, null, "2026-12-04"),
    formatMechanicJobLine("order", order, null, "2026-12-04"),
    formatBookingFollowup(booking),
    formatOrderFollowup(order),
    formatPickupReminder(booking, "2026-12-08"),
    formatAppointmentReminderStaffTelegram(booking, "2026-12-05"),
  ];
  for (const output of outputs) {
    if (output.includes(booking.job_id) || output.includes(order.order_id)) {
      throw new Error(`Identifier leaked into group output: ${output}`);
    }
    if (!output.includes("@ballkmo")) throw new Error(`Mechanic mention missing: ${output}`);
  }
});

Deno.test("mechanic line trims and escapes bike, normalizes booking items, filters placeholder, and shows overdue date without year", () => {
  const bookingLine = formatMechanicJobLine("booking", {
    ...booking,
    brand: " <Honda> ",
    model: " CRF300L ",
  }, "backup", "2026-12-04");
  if (bookingLine !== "• &lt;Honda&gt; CRF300L — แคชบาร์, ไฟสปอร์ตไลท์ · จบ 8 ธ.ค. · @ballkmo") {
    throw new Error(`Unexpected booking line: ${bookingLine}`);
  }

  const orderLine = formatMechanicJobLine("order", order, "backup", "2026-12-04");
  if (orderLine !== "• Honda CRF300L — แคชบาร์ท้าย · ส่ง 1 ธ.ค. (เลย 3 วัน) · @ballkmo") {
    throw new Error(`Unexpected order line: ${orderLine}`);
  }
  if (formatItems(order.items) !== "แคชบาร์ท้าย / อื่นๆ / ระบุเพิ่มเติม") {
    throw new Error("formatItems behavior changed");
  }
});

Deno.test("missing bike and date are rendered without stray separators", () => {
  const line = formatMechanicJobLine("order", {
    ...order,
    brand: " ",
    model: null,
    items: ["แร็ค"],
    due_date: null,
    assigned_mechanic_username: null,
  }, "default-mech", "2026-12-04");
  if (line !== "• แร็ค · ยังไม่กำหนดวัน · @default-mech") throw new Error(line);
});

Deno.test("customer appointment LINE text remains byte-for-byte unchanged", () => {
  const message = formatAppointmentReminderLine({ ...booking, brand: "Honda", product: "แคชบาร์" });
  const expected = [
    "แจ้งเตือนจาก KMO Rack Bar Custom",
    "พรุ่งนี้มีนัดเข้าร้านวันที่ 5 ธ.ค. 2569 ครับ",
    "รถ: Honda CRF300L",
    "งาน: แคชบาร์",
    "ถ้าต้องเลื่อนนัด รบกวนทัก LINE หรือโทรแจ้งร้านล่วงหน้าครับ",
  ].join("\n");
  if (message !== expected) throw new Error(`Customer LINE text changed:\n${message}`);
});

Deno.test("followup card shows Thai status and date direction", () => {
  const orderCard = formatOrderFollowup(order);
  if (!orderCard.includes("📅 ต้องส่ง 1 ธ.ค. (เลย 3 วัน)")) throw new Error(orderCard);
  if (!orderCard.includes("ตอนนี้: 🔧 กำลังผลิต")) throw new Error(orderCard);
  const bookingCard = formatBookingFollowup({ ...booking, pickup_date: "2026-12-04" });
  if (!bookingCard.includes("📅 ต้องจบ 4 ธ.ค. (วันนี้)")) throw new Error(bookingCard);
  if (!bookingCard.includes("ตอนนี้: 🔧 กำลังทำ")) throw new Error(bookingCard);
});
