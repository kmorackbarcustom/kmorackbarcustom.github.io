# KMO Queue PostgreSQL tests

30/30 passed, 0 failed.

| Case | Result | Detail |
|---|---|---|
| Migration idempotent x2 | PASS | รัน migration จริงสองรอบ |
| S1 Thursday normal blocked by rule 2 | PASS |  |
| S1 propose finds next open day | PASS |  |
| S2 Shopee cap 4 allowed | PASS |  |
| S2 Owner confirmation required | PASS | ต้อง raise เมื่อไม่มีข้อมูลยืนยัน |
| S2 placement audit written | PASS |  |
| S3 fourth small job blocked by rule 3 | PASS |  |
| S3b third small job uses job count | PASS |  |
| S4 Shopee cannot exceed 4 | PASS |  |
| S4 no impossible displacement option | PASS |  |
| S4 Tuesday general disallowed rule 5 | PASS |  |
| S4b displace option offered to Tuesday | PASS | [{"day":"2026-12-14","kind":"displace","move":[{"to":"2026-12-15","from":"2026-12-14","order_id":"00000000-0000-0000-0000-000000000010"}]}] |
| S4b placement and moved allocation persisted | PASS |  |
| S6 item table returns 3 not orders.unit=1 | PASS |  |
| S6 unknown type raises | PASS | ชนิดที่ไม่มีในตารางต้อง raise |
| S6 unit value is data driven | PASS |  |
| S7 bookings checksum unchanged | PASS | 15c9f397c1aa4af782a11442089d3f7f |
| S8 anon/authenticated denied and service_role granted | PASS |  |
| S8 propose/check_day read only | PASS | 1:1:1:1:0:7:5 |
| S8 role invocation checks | PASS | anon/authenticated ถูกปฏิเสธครบ 4 RPC; service_role=SET 1; unexpected= |
| S9 holiday denied | PASS |  |
| S9 today and past denied | PASS |  |
| S9 duplicate placement raises | PASS | ลงออเดอร์เดิมซ้ำต้อง raise |
| S9 in_progress cannot move | PASS | ย้ายได้เฉพาะ pending |
| S9 Shopee cannot move | PASS | ห้ามย้ายออเดอร์ Shopee |
| MUT cap_normal 3->4 breaks S1 guard | PASS |  |
| MUT small_max_jobs 3->4 breaks S3 guard | PASS |  |
| MUT lead_days 1->0 breaks S4 due guard | PASS |  |
| MUT remove confirmation check breaks S2 guard | PASS | ERROR:  23502: null value in column "confirmed_by" of relation "kmo_queue_placements" violates not-null constraint DETAIL:  Failing row contains (54e64f02-2bed-4270-bba0-90701a3db9bb, 00000000-0000-0000-0000-000000000025, 2026-12-10, 1.00, Customer, null, null, {"check": {"cap": 4, "rule": 3, "reason": "?????????????????????..., null, 2026-12-01 09:22:03.430163+07). CONTEXT:  SQL statement "insert into public.kmo_queue_placements(order_id,work_date,units,channel,confirmed_by,confirmation_note,rule_snapshot,moved_from)   values(p_order_id,p_day,v_units,v_order.channel,btrim(p_confirmed_by),btrim(p_confirmation_note),v_snapshot,case when jsonb_array_length(v_moved)>0 then array(select distinct (x->>'from')::date from jsonb_array_elements(v_moved) x) else null end)" PL/pgSQL function kmo_queue_place(uuid,jsonb,date,text,text,jsonb) line 31 at SQL statement SCHEMA NAME:  public TABLE NAME:  kmo_queue_placements COLUMN NAME:  confirmed_by LOCATION:  ExecConstraints, execMain.c:2009 |
| MUT grant anon execute breaks S8 guard | PASS |  |
