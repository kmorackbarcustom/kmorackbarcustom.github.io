# KMO Queue PostgreSQL tests

11/14 passed, 3 failed.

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
| S3c excluding moved small order still sees large job | FAIL |  |
| S4 Shopee cannot exceed 4 | PASS |  |
| S4 no impossible displacement option | PASS |  |
| S4 Tuesday general disallowed rule 5 | PASS |  |
| S4b displace option offers both destination keys | FAIL | [{"day":"2026-12-14","kind":"displace","move":[{"to":"2026-12-15","from":"2026-12-14","order_id":"00000000-0000-0000-0000-000000000010"}]}] |
| Harness execution | FAIL | psql failed: ERROR:  23502: null value in column "work_date" of relation "production_allocations" violates not-null constraint DETAIL:  Failing row contains (c652c3c8-35f6-4711-9cd5-cc8804359bfe, 00000000-0000-0000-0000-000000000010, null, 3.00, customer, 2026-12-01 09:43:47.406726+07). CONTEXT:  SQL statement "insert into public.production_allocations(order_id,work_date,units,source) values(v_order.id,v_to,v_move_units,'customer')" PL/pgSQL function kmo_queue_place(uuid,jsonb,date,text,text,jsonb) line 20 at SQL statement SCHEMA NAME:  public TABLE NAME:  production_allocations COLUMN NAME:  work_date LOCATION:  ExecConstraints, execMain.c:2009  |
