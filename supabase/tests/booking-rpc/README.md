# Booking RPC contract

Run offline tests from the repository root with `node supabase/tests/booking-rpc/run.mjs`. The runner locates PostgreSQL 17 tools (`psql`, `pg_ctl`, `initdb`, and `createdb`) from `PATH` by default, adding `.exe` on Windows. Set `KMO_PG_BIN` to select a directory containing these tools. Temporary database files use a directory under the operating system's temporary folder by default; set `KMO_PG_CACHE_DIR` to select another parent directory. The runner binds only to `127.0.0.1:54329` by default and accepts `KMO_PG_TEST_PORT` to select an isolated lane port (`KMO_BOOKING_RPC_PORT` remains a legacy alias). It loads the selected baseline blocks, creates local `anon` / `authenticated` / `service_role` roles and a `net.http_post` stub, then stops and removes the temporary data directory. It never connects to Supabase.

## RPCs

### `create_booking(p_payload jsonb, p_request_id uuid) returns jsonb`

Example payload follows `booking.html` fields. `queue_status` and `production_status` may be sent by the existing page but are ignored; the function sets them to `ยืนยัน` and `รอเริ่มงาน`.

```json
{
  "customer_name": "ชื่อผู้จอง",
  "phone": "เบอร์โทร",
  "source": "line",
  "line_uid": "LINE user id or null",
  "brand": "Honda",
  "model": "ADV350",
  "product": "รายการบริการ",
  "color": "ดำ",
  "appointment_date": "2026-11-16",
  "pickup_date": "2026-11-18",
  "cart_meta": {},
  "estimated_total": 0,
  "source_page": "booking.html"
}
```

Call with a client-generated UUID request ID and retain it for retries. The response is `{"job_id":"KLI-2611-0001","booking_id":123,"replay":false}`; repeating the same request ID returns the original row with `replay:true`. The sequence is zero-padded to four digits through `9999`, then keeps its full width (for example, `10000`).

Only `customer_name`, `phone`, `source`, `line_uid`, `brand`, `model`, `product`, `color`, `appointment_date`, `pickup_date`, `cart_meta`, `estimated_total`, and `source_page` are read from the JSON. Other keys are ignored. Required fields are customer name, phone, source, brand, product, appointment date, and pickup date.

`KMO_` errors are emitted as SQLSTATE `P0001` with the exact code as the message:

| Code | Meaning |
|---|---|
| `KMO_BAD_REQUEST` | Missing required input, null request ID, or invalid date/amount representation |
| `KMO_APPOINT_PAST` | Appointment is before `kmo_today()` in Asia/Bangkok |
| `KMO_APPOINT_CLOSED_WEEKDAY` | Appointment is Tuesday |
| `KMO_APPOINT_HOLIDAY` | Appointment date exists in `holidays` |
| `KMO_PICKUP_MISSING` | Pickup date is empty |
| `KMO_PICKUP_BEFORE_APPOINT` | Pickup precedes appointment |
| `KMO_BAD_REQUEST` | Pickup is more than 180 calendar days after appointment |
| `KMO_MIN_WORKDAYS` | Fewer than two working days after excluding Tuesdays and dates in `holidays` |
| `KMO_DAY_FULL` | Three active bookings already use that appointment date |

### `attach_booking_images(p_request_id uuid, p_images text[]) returns void`

The request ID must belong to a booking whose `images` array is empty. Up to 10 URLs are accepted; each must be at most 500 characters and begin with `https://xfhpwxjywqgqefbncumm.supabase.co/storage/v1/object/public/booking-images/`. Errors: `KMO_BAD_REQUEST`, `KMO_TOO_MANY_IMAGES`, `KMO_IMAGE_URL_INVALID`, `KMO_REQUEST_NOT_FOUND`, `KMO_IMAGES_ALREADY_ATTACHED` (all SQLSTATE `P0001`).

### `get_booking_day_usage(p_start date, p_end date)`

Returns one row per date: `(day, used, cap, is_closed, closed_reason)`. `closed_reason` is `weekday`, `holiday`, or null; Tuesday takes precedence if a date matches both. Ranges longer than 366 dates or reversed/null ranges raise `KMO_BAD_RANGE` (`P0001`).

## Holiday conflict notification

The `holidays` trigger calls the existing Telegram function URL with this JSON body; it sends no phone number or LINE UID:

```json
{
  "type": "HOLIDAY_CONFLICT",
  "table": "holidays",
  "record": { "id": 1, "date": "2026-11-19", "reason": "...", "created_at": "..." },
  "bookings": [
    {
      "job_id": "KLI-2611-0001",
      "customer_name": "ชื่อผู้จอง",
      "brand": "Honda",
      "model": "ADV350",
      "appointment_date": "2026-11-19",
      "pickup_date": "2026-11-21",
      "hit": "appointment"
    }
  ]
}
```

`hit` is `appointment`, `pickup`, or `both`. No overlapping active booking means no post. Notification errors are swallowed so the holiday write succeeds. `telegram-notify` does not yet handle this type; receiver support is tracked separately.

## เพดานช่วงวันรับรถ 180 วัน

`pickup_date` ห่างจาก `appointment_date` ได้ไม่เกิน 180 วันปฏิทิน: 180 วันผ่าน และ 181 วันขึ้นไปถูกปฏิเสธด้วย `KMO_BAD_REQUEST` (`P0001`). ระยะห่างคำนวณจากวันนัด ไม่ใช่วันปัจจุบัน. ด่านอยู่หลัง replay และการตรวจวันนัด/วันที่รับรถก่อนวันนัด แต่ก่อนนับวันทำงาน เพื่อปฏิเสธช่วงที่ยาวก่อน `generate_series` สแกนข้อมูล.

This follow-up migration adds another `create_booking` guard. Apply the migrations in order: `20261116090000_booking_rpc_hardening.sql`, `20261116100000_booking_rpc_followup_f8_f9.sql`, then `20261116110000_booking_rpc_pickup_horizon.sql`; roll them back in reverse order. Existing bookings are not checked retroactively.

## Follow-up migration

Apply `20261116090000_booking_rpc_hardening.sql` first, then `20261116100000_booking_rpc_followup_f8_f9.sql`. The follow-up migration removes pre-existing orphaned `booking_requests` before adding `booking_requests_job_id_fkey`; deleting a booking then cascades to its request row. Retrying that request ID creates a new booking (`replay:false`) with a newly allocated job ID because the counter never moves backwards. Calling `attach_booking_images` after the booking is deleted and before retry returns `KMO_REQUEST_NOT_FOUND`.

`generate_job_id` now allocates from the same counter as `kmo_next_job_id`. Its month uses Bangkok time, so on the first day of a month it switches at 00:00 Thailand time instead of waiting until 07:00. Each call consumes a sequence value even if the caller does not insert a booking, so job ID gaps can occur.

### Special holidays do not count as working days

`create_booking` counts dates in the inclusive `[appointment_date, pickup_date]` range that are neither regular closed weekdays (Tuesday) nor present in `holidays`. The count stops as soon as the configured minimum is reached, so a distant pickup date does not require scanning the entire range. The appointment date is still rejected when closed; a pickup date on a closed day remains allowed but does not count as a working day. Adding or removing a holiday affects the next booking call immediately.

`HOLIDAY_CONFLICT` behavior is unchanged: inserting a special holiday still notifies staff when it overlaps an already-booked appointment or pickup date. Existing bookings are not revalidated when a holiday is later added.

**Deployment note:** this migration updates the `create_booking` function and `generate_job_id`. Previously accepted bookings are not checked retroactively. Function hashes were not checked before or after this offline migration (`UNVERIFIED`).

Roll back `20261116100000_booking_rpc_followup_f8_f9.down.sql` first, then `20261116090000_booking_rpc_hardening.down.sql`. The first rollback removes the FK and restores the baseline `generate_job_id` definition; the second removes the counter and RPC objects.
