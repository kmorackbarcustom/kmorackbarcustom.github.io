# Mutation checks

57/57 mutants made their mapped invariant fail.

| Mutation | Result | Test evidence |
|---|---|---|
| capacity 1.0 to 1.5 | RED | test output=GRANT; f; ROLLBACK |
| remove Tuesday closure | RED | test output=GRANT; f; ROLLBACK |
| ignore holidays | RED | test output=INSERT 0 1; f; ROLLBACK |
| ready date uses two workdays | RED | test output={"ok": true, "changed_count": 1}; f; ROLLBACK |
| Shopee deadline workday is not the latest feasible day | RED | test output={"ok": true, "changed_count": 1}; f; ROLLBACK |
| Shopee does not warn when best placement is late | RED | test output={"ok": true, "changed_count": 1}; f; ROLLBACK |
| Shopee does not use configured lead time | RED | test output={"ok": true, "changed_count": 1}; f; ROLLBACK |
| Shopee missing deadline writes due date | RED | test output={"ok": true, "changed_count": 1}; f; ROLLBACK |
| new order emits false due-shift event | RED | test output={"ok": true, "changed_count": 1}; f; ROLLBACK |
| due-shift event is cleared on repeated replan | RED | test output={"ok": true, "changed_count": 0}; f; ROLLBACK |
| due-before-ready remains active while condition holds | RED | test output={"ok": true, "changed_count": 0}; f; ROLLBACK |
| pickup cap two to three | RED | test output=INSERT 0 2; f; ROLLBACK |
| pickup options allow normal order on full day | RED | test output=INSERT 0 1; f; ROLLBACK |
| normal pickup booking blocked at full production load | RED | test output=DO; f; ROLLBACK |
| ready-stock pickup gets false capacity conflict | RED | test output={"ok": true, "changed_count": 0}; f; ROLLBACK |
| frozen pickup uses stored null readiness | RED | test output={"ok": true, "changed_count": 0}; f; ROLLBACK |
| partial Shopee collision checks capacity per original day | RED | test output={"ok": true, "changed_count": 3}; f; ROLLBACK |
| customer block can restart inside old span | RED | test output={"ok": true, "changed_count": 2}; f; ROLLBACK |
| closed pickup order booking accepted | RED | test output=DO; f; ROLLBACK |
| disable freeze | RED | test output={"ok": true, "changed_count": 7}; f; ROLLBACK |
| rack weight one | RED | test output=GRANT; f; ROLLBACK |
| grant replan to anon | RED | test output=GRANT; f; ROLLBACK |
| idempotence changes allocation | RED | test output={"ok": true, "changed_count": 0}; f; ROLLBACK |
| anon wrapper accepts ready-stock bypass | RED | test output=RESET; f; ROLLBACK |
| ready stock consumes mechanic capacity | RED | test output={"ok": true, "changed_count": 0}; f; ROLLBACK |
| deadline RPC accepts non-Shopee orders | RED | test output=INSERT 0 1; f; ROLLBACK |
| deadline RPC accepts closed orders | RED | test output=INSERT 0 1; f; ROLLBACK |
| deadline RPC accepts null date | RED | test output=INSERT 0 1; f; ROLLBACK |
| deadline RPC accepts a past date | RED | test output=INSERT 0 1; f; ROLLBACK |
| deadline RPC does not set due_date to the requested date | RED | test output=INSERT 0 1; f; ROLLBACK |
| frozen readiness includes past allocations | RED | test output=INSERT 0 1; f; ROLLBACK |
| frozen deadline update writes ready_date to orders | RED | test output={"id": "00000000-0000-0000-0000-000000000937", "due_date": "2026-12-15", "order_id": "M937", "warnings": [], "work_days": [], "ready_date": "2026-12-07", "start_date": null, "shopee_deadline": "2026-12-15"}; f; ROLLBACK |
| deadline wrapper returns only the legacy payload | RED | test output=INSERT 0 1; f; ROLLBACK |
| order submit does not store trimmed note | RED | test output=GRANT; f; ROLLBACK |
| Shopee deadline wrapper grants public access | RED | test output=GRANT; f; ROLLBACK |
| CustomerOrder.html: CustomerOrder side rack weight | RED | mutated source violates mapped invariant |
| CustomerOrder.html: CustomerOrder rear rack weight | RED | mutated source violates mapped invariant |
| CustomerOrder.html: CustomerOrder brace weight | RED | mutated source violates mapped invariant |
| CustomerOrder.html: CustomerOrder other weight | RED | mutated source violates mapped invariant |
| CustomerOrder.html: CustomerOrder stores and summarizes note outside items | RED | mutated source violates mapped invariant |
| CustomerOrder.html: CustomerOrder review conditionally shows escaped submitted note | RED | mutated source violates mapped invariant |
| CustomerOrder.html: CustomerOrder review retains slip reminder and error translation | RED | mutated source violates mapped invariant |
| CustomerOrder.html: CustomerOrder estimated date labels in both languages | RED | mutated source violates mapped invariant |
| ShopeeOrder.html: ShopeeOrder rack weights | RED | mutated source violates mapped invariant |
| ShopeeOrder.html: ShopeeOrder brace and other weights | RED | mutated source violates mapped invariant |
| ShopeeOrder.html: ShopeeOrder note is stored and displayed separately | RED | mutated source violates mapped invariant |
| AdminOrderDashboard.html: AdminOrderDashboard capacity is one unit | RED | mutated source violates mapped invariant |
| AdminOrderDashboard.html: AdminOrderDashboard missing Shopee deadline has no due-date fallback | RED | mutated source violates mapped invariant |
| AdminOrderDashboard.html: AdminOrderDashboard shows missing deadline explicitly | RED | mutated source violates mapped invariant |
| AdminOrderDashboard.html: AdminOrderDashboard conditionally shows ready date | RED | mutated source violates mapped invariant |
| AdminOrderDashboard.html: AdminOrderDashboard owner details conditionally render unmasked note | RED | mutated source violates mapped invariant |
| AdminOrderDashboard.html: AdminOrderDashboard displays deadline RPC errors | RED | mutated source violates mapped invariant |
| AdminOrderDashboard.html: AdminOrderDashboard ready-stock button calls the approved RPC contract | RED | mutated source violates mapped invariant |
| supabase/schedule_rpc.sql: schedule_rpc has transactional migration guard | RED | mutated source violates mapped invariant |
| CustomerOrder.html: CustomerOrder.html has no duplicate function declarations | RED | mutated source violates mapped invariant |
| ShopeeOrder.html: ShopeeOrder.html has no duplicate function declarations | RED | mutated source violates mapped invariant |
| AdminOrderDashboard.html: AdminOrderDashboard.html has no duplicate function declarations | RED | mutated source violates mapped invariant |
