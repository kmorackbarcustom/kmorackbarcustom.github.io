# KMO Queue PostgreSQL tests

56/56 passed, 0 failed.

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
| S3c excluding moved small order still sees large job | PASS |  |
| S4 Shopee cannot exceed 4 | PASS |  |
| S4 no impossible displacement option | PASS |  |
| S4 Tuesday general disallowed rule 5 | PASS |  |
| S4b displace option offers both destination keys | PASS | [{"day":"2026-12-14","kind":"displace","move":[{"to":"2026-12-15","from":"2026-12-14","to_day":"2026-12-15","order_id":"00000000-0000-0000-0000-000000000010"}]}] |
| S4b placement and moved allocation persisted | PASS |  |
| S4c place accepts proposed to key | PASS |  |
| S4d missing move destination raises | PASS | ERROR:  P0001: ??????????????????????????????????? CONTEXT:  PL/pgSQL function kmo_queue_place(uuid,jsonb,date,text,text,jsonb) line 22 at RAISE LOCATION:  exec_stmt_raise, pl_exec.c:3924 |
| S4e invalid move from mismatch raises | PASS | ERROR:  P0001: ??????????????????????????????????? allocation CONTEXT:  PL/pgSQL function kmo_queue_place(uuid,jsonb,date,text,text,jsonb) line 20 at RAISE LOCATION:  exec_stmt_raise, pl_exec.c:3924 |
| S4e invalid move allocation source differs from p_day raises | PASS | ERROR:  P0001: ?????????????????????????????????????????????? CONTEXT:  PL/pgSQL function kmo_queue_place(uuid,jsonb,date,text,text,jsonb) line 19 at RAISE LOCATION:  exec_stmt_raise, pl_exec.c:3924 |
| S4e invalid move destination equals p_day raises | PASS | ERROR:  P0001: ?????????????????????????????????????? CONTEXT:  PL/pgSQL function kmo_queue_place(uuid,jsonb,date,text,text,jsonb) line 23 at RAISE LOCATION:  exec_stmt_raise, pl_exec.c:3924 |
| S6 item table returns 3 not orders.unit=1 | PASS |  |
| S6 unknown type raises | PASS | ชนิดที่ไม่มีในตารางต้อง raise |
| S6 unit value is data driven | PASS |  |
| S4e lowercase Shopee gets cap 4 | PASS |  |
| S4f Shopee priority gets cap 4 | PASS |  |
| S4g lowercase Shopee order is not displaced | PASS |  |
| S10 small Shopee rule enabled at 1 | PASS |  |
| S10 small Shopee rule disabled at 0 uses cap 4 | PASS |  |
| S11 Tuesday available by default | PASS |  |
| S11 Tuesday closed when configured | PASS |  |
| S11 invalid check_day inputs raise | PASS |  |
| S12 non-pending order cannot be placed | PASS |  |
| S12 missing due raises | PASS |  |
| S12 Shopee missing deadline and due raises | PASS |  |
| S12 null status is treated as pending in load | PASS |  |
| S12 placement order delete is restricted | PASS |  |
| S12 propose respects configured horizon | PASS | [{"reason":"???????????????????????? ??????????? 3","work_date":"2026-12-08","load_jobs_after":1,"load_units_after":1},{"reason":"???????????????????????? ??????????? 3","work_date":"2026-12-09","load_jobs_after":1,"load_units_after":1},{"reason":"???????????????????????? ??????????? 3","work_date":"2026-12-10","load_jobs_after":1,"load_units_after":1}] |
| S7 bookings checksum unchanged | PASS | 15c9f397c1aa4af782a11442089d3f7f |
| S8 anon/authenticated denied and service_role granted | PASS |  |
| S8 service_role queue tables select only | PASS |  |
| S8 propose/check_day read only | PASS | 1:1:1:1:0:15:5 |
| S8 role invocation checks | PASS | anon/authenticated ถูกปฏิเสธครบ 4 RPC; service_role=SET 1; unexpected= |
| S9 holiday denied | PASS |  |
| S9 today and past denied | PASS |  |
| S9 duplicate placement raises | PASS | ลงออเดอร์เดิมซ้ำต้อง raise |
| S9 in_progress cannot move | PASS | ย้ายได้เฉพาะ pending |
| S9 Shopee cannot move | PASS | ห้ามย้ายออเดอร์ Shopee |
| MUT #1 wrong small-job exclusion breaks capacity guard | PASS | mutant check_day allowed=true; expected false with cashbar load=3 |
| MUT #2 dropping to alias breaks move contract | PASS | ERROR:  P0001: ??????????????????????????????????? CONTEXT:  PL/pgSQL function kmo_queue_place(uuid,jsonb,date,text,text,jsonb) line 22 at RAISE LOCATION:  exec_stmt_raise, pl_exec.c:3924 |
| MUT #3 raw lowercase channel breaks Shopee capacity | PASS | mutant place status=1; expected placement to succeed under cap 4; ERROR:  P0001: ???????????: ????????????????? 3 ????? ??????????? 2 CONTEXT:  PL/pgSQL function kmo_queue_place(uuid,jsonb,date,text,text,jsonb) line 38 at RAISE LOCATION:  exec_stmt_raise, pl_exec.c:3924 |
| MUT #4 removing pending guard permits cancelled order | PASS | mutant place status=0; cancelled order was accepted |
| MUT #5 removing null guards accepts invalid check and missing due | PASS | mutant check_day status=0; missing-due place status=0 |
| MUT #6 removing move source guards accepts false from | PASS | mutant place status=0; accepted from=2026-12-13 while allocation is 2026-12-14 |
| MUT #9 ignoring small_rule_applies_shopee=0 applies small cap | PASS | mutant allowed=false with small_rule_applies_shopee=0 and load=3; should use cap 4 |
| MUT #10 removing configured close-day branch allows Tuesday | PASS | mutant allowed=true with closed_dow_2=1 on Tuesday |
| MUT remove confirmation check breaks S2 guard | PASS | ERROR:  23502: null value in column "confirmed_by" of relation "kmo_queue_placements" violates not-null constraint DETAIL:  Failing row contains (e894b499-7fe3-4a69-b5cc-e58f1604bb8c, 00000000-0000-0000-0000-000000000063, 2026-12-10, 1.00, Customer, null, null, {"check": {"cap": 3, "rule": 3, "reason": "?????????????????????..., null, 2026-12-01 09:39:04.555246+07). CONTEXT:  SQL statement "insert into public.kmo_queue_placements(order_id,work_date,units,channel,confirmed_by,confirmation_note,rule_snapshot,moved_from)   values(p_order_id,p_day,v_units,v_order.channel,btrim(p_confirmed_by),btrim(p_confirmation_note),v_snapshot,case when jsonb_array_length(v_moved)>0 then array(select distinct (x->>'from')::date from jsonb_array_elements(v_moved) x) else null end)" PL/pgSQL function kmo_queue_place(uuid,jsonb,date,text,text,jsonb) line 42 at SQL statement SCHEMA NAME:  public TABLE NAME:  kmo_queue_placements COLUMN NAME:  confirmed_by LOCATION:  ExecConstraints, execMain.c:2009 |
| MUT grant anon execute breaks S8 guard | PASS |  |
