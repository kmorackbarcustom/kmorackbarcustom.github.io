# KMO order queue PostgreSQL results

Dry run uses synthetic order labels and dates only. Frozen fixture load on 2026-12-02 remains 2 units and is reported without changing it. Schedule health: `[{"reason": "over_capacity", "work_date": "2026-12-02", "over_units": 1.00, "total_units": 2.00, "shopee_units": null, "customer_units": 2.00}]`.

| shopee_order_id | fixture deadline | work_days | ready_date | warnings |
|---|---|---|---|---|
| MOCK-SHP-1 | 2026-12-03 | 2026-12-04 | 2026-12-07 | shopee_late |
| MOCK-SHP-2 | 2026-12-05 | 2026-12-05 | 2026-12-09 | shopee_late |
| MOCK-SHP-3 | missing | 2026-12-06 | 2026-12-10 | shopee_missing_deadline |
| MOCK-SHP-4 | missing | 2026-12-07 | 2026-12-11 | shopee_missing_deadline |

Replan output: {"ok": true, "changed_count": 4}

## Automated cases

209/209 passed, 0 failed.

| Case | Result | Detail |
|---|---|---|
| fixture starts with the documented live ACL matrix | PASS |  |
| migration applies twice | PASS |  |
| migration leaves the documented live ACL matrix | PASS |  |
| schedule_rpc.sql aborts atomically when T3 is present | PASS | public function definitions and ACLs unchanged after guard failure |
| deadline RPC is service-role only | PASS |  |
| deadline RPC takes schedule lock before reading or mutating orders | PASS |  |
| deadline RPC raises when order is missing | PASS |  |
| deadline RPC raises for non-Shopee order | PASS |  |
| deadline RPC raises for closed order | PASS |  |
| deadline RPC raises for null date | PASS |  |
| deadline RPC raises for past date | PASS |  |
| deadline RPC accepts today and returns required fields | PASS |  |
| deadline RPC records staff actor and source | PASS |  |
| deadline RPC returns string warning array | PASS |  |
| deadline RPC accepts holiday target date | PASS |  |
| legacy deadline RPC is a wrapper with identical response fields | PASS |  |
| legacy wrapper returns JSON object | PASS |  |
| frozen Shopee stays allocated and calculates late readiness from all allocation dates | PASS |  |
| frozen Shopee on-time date resolves late warning and does not move allocation | PASS |  |
| frozen Shopee with only a past allocation reports late from its historical readiness | PASS | {"id":"00000000-0000-0000-0000-000000000938","due_date":"2026-12-07","order_id":"T-938","warnings":["shopee_late"],"work_days":[],"ready_date":"2026-12-11","start_date":null,"shopee_deadline":"2026-12-07"} |
| ready-stock Shopee readiness is today and work days exclude today | PASS |  |
| order note is trimmed and does not add product units | PASS |  |
| blank note is stored as null without changing units | PASS |  |
| POSIX-style separators and CRLF source are portable | PASS | same migration read through slash path; first application used CRLF input |
| item weights sum to 2.0 | PASS | {"units": 2.00, "unknown_items": []} |
| most conservative keyword wins (rack + extra bar = 0.5) | PASS |  |
| unknown and empty item labels use 0.5 | PASS |  |
| Tuesday excluded and holiday excluded | PASS |  |
| holiday skipped by workday add | PASS |  |
| Wednesday production has Saturday ready date | PASS |  |
| exact-cap mixed job is allocated one day | PASS |  |
| ready date is third workday after final production day | PASS |  |
| 1.25 units split one plus one quarter across two days | PASS |  |
| all future allocations stay at or under 1.0 | PASS |  |
| no Tuesday or holiday allocation | PASS |  |
| production skips configured holiday | PASS |  |
| new customer order does not emit a due-shift warning | PASS |  |
| customer orders are FIFO | PASS | 2026-12-09 then 2026-12-10 |
| Shopee receives capacity before customer | PASS |  |
| customer outside Shopee collision keeps its position | PASS |  |
| customer due date tracks ready date and due shift event exists | PASS |  |
| due-shift event remains active and unique across repeated replans | PASS |  |
| Shopee placement does not exceed cap | PASS |  |
| missing Shopee deadline never uses due_date and warns | PASS |  |
| Shopee without deadline leaves due date null | PASS |  |
| Tuesday Shopee deadline uses latest on-time production day | PASS |  |
| holiday Shopee deadline uses latest on-time production day | PASS |  |
| Shopee deadline missed at best placement emits late warning | PASS |  |
| Shopee lead time follows queue configuration | PASS |  |
| customer position is retained across a closed Tuesday gap | PASS |  |
| 1.25-unit customer block moves beyond its old last day | PASS |  |
| partial Shopee collision moves the whole customer block and retains unrelated block | PASS |  |
| customer does not retain a holiday allocation | PASS |  |
| same order with allocation today is frozen | PASS |  |
| all four completed/canceled statuses release future allocation | PASS |  |
| in progress allocation stays fixed and missing allocation stays unplaced | PASS |  |
| customer wrapper returns legacy JSON keys | PASS |  |
| customer wrapper created queued normal order; actor spoof rejected | PASS |  |
| customer wrapper creates allocation through central path | PASS |  |
| Shopee wrapper returns legacy keys, ignores ready flag, and sets literal channel and priority | PASS |  |
| replan is idempotent | PASS |  |
| audit ignores updates with no field change | PASS |  |
| definer audit trigger writes for orders updater without audit grant | PASS | [{"id":"55ddcb43-59af-4811-93b1-df49ec6bb297","order_id":"b4be3237-38c3-4549-b166-2ae2b698f26e","field":"status","old_value":null,"new_value":"pending","changed_at":"2026-12-03T00:12:31.769193+07:00","actor":"postgres","source":"form"}, {"id":"627d072b-9d9d-4799-86a7-6429fa4865fc","order_id":"b4be3237-38c3-4549-b166-2ae2b698f26e","field":"start_date","old_value":null,"new_value":"2026-12-09","changed_at":"2026-12-03T00:12:31.769193+07:00","actor":"postgres","source":"replan"}, {"id":"12b642ad-098f-43af-b6eb-4f86ab16835e","order_id":"b4be3237-38c3-4549-b166-2ae2b698f26e","field":"due_date","old_value":null,"new_value":"2026-12-12","changed_at":"2026-12-03T00:12:31.769193+07:00","actor":"postgres","source":"replan"}, {"id":"ba1b0da8-5a30-4e27-81a3-d5dca48c4536","order_id":"b4be3237-38c3-4549-b166-2ae2b698f26e","field":"ready_date","old_value":null,"new_value":"2026-12-12","changed_at":"2026-12-03T00:12:31.769193+07:00","actor":"postgres","source":"replan"}, {"id":"a100351b-a636-4cba-ac92-1e15a922f7d1","order_id":"b4be3237-38c3-4549-b166-2ae2b698f26e","field":"unit","old_value":null,"new_value":"1.0","changed_at":"2026-12-03T00:12:31.769193+07:00","actor":"postgres","source":"replan"}, {"id":"bd3075f9-3faf-4dae-b9c3-ffe06d93dcaf","order_id":"b4be3237-38c3-4549-b166-2ae2b698f26e","field":"start_date","old_value":"2026-12-09","new_value":"2026-12-10","changed_at":"2026-12-03T00:12:32.012761+07:00","actor":"postgres","source":"replan"}, {"id":"23116438-1e76-42aa-aee5-2757d4d3fc51","order_id":"b4be3237-38c3-4549-b166-2ae2b698f26e","field":"due_date","old_value":"2026-12-12","new_value":"2026-12-13","changed_at":"2026-12-03T00:12:32.012761+07:00","actor":"postgres","source":"replan"}, {"id":"a9e407e2-047a-43a5-bdf4-245401bfc52a","order_id":"b4be3237-38c3-4549-b166-2ae2b698f26e","field":"ready_date","old_value":"2026-12-12","new_value":"2026-12-13","changed_at":"2026-12-03T00:12:32.012761+07:00","actor":"postgres","source":"replan"}, {"id":"cf9df97d-41d0-462b-be50-e7b2a66b9b09","order_id":"b4be3237-38c3-4549-b166-2ae2b698f26e","field":"status","old_value":"pending","new_value":"in_progress","changed_at":"2026-12-03T00:12:32.39007+07:00","actor":"postgres (limited_writer)","source":"unknown"}] |
| events and audit RLS grants are restricted | PASS |  |
| internal RPC grants are service-role only and public intake remains available | PASS |  |
| anon cannot invoke replan | PASS |  |
| anon cannot write allocation or queue internals | PASS |  |
| authenticated cannot invoke replan | PASS |  |
| authenticated cannot write allocation or queue internals | PASS |  |
| pickup options start on or after ready date | PASS |  |
| pickup before ready is rejected | PASS |  |
| third pickup customer per day rejected | PASS |  |
| Tuesday and holiday are omitted from pickup choices | PASS |  |
| holiday is omitted from pickup choices | PASS |  |
| ready stock has no allocation and ready today | PASS |  |
| mark-ready releases future load and does not advance other customer | PASS |  |
| mark-ready is idempotent | PASS |  |
| anon cannot mark ready stock | PASS |  |
| in-progress future-only allocation cannot be marked ready | PASS |  |
| order with allocation today cannot be marked ready | PASS |  |
| ready-stock pickup remains available when mechanic load is full | PASS |  |
| ready-stock pickup can book fully-loaded workday | PASS |  |
| normal pickup is unavailable on a fully loaded production day | PASS |  |
| ready-stock reservation does not create a capacity conflict | PASS |  |
| frozen pickup conflict uses effective ready date | PASS |  |
| replan does not duplicate active pickup conflicts | PASS |  |
| closed order cannot book pickup | PASS |  |
| queue move past reserved pickup day creates conflict without deleting appointment | PASS |  |
| unknown items warn and use 0.5 units; early request creates event | PASS |  |
| due-before-ready warning persists while request is still early | PASS |  |
| closing an order resolves its due warnings | PASS |  |
| due-before-ready resolves when requested date reaches readiness | PASS |  |
| service submit accepts ready stock and returns same-day readiness | PASS |  |
| non-pickup order gets no options | PASS |  |
| audit trigger records changed delivery type | PASS | 1 |
| synthetic production-like dry run completed | PASS | [{"shopee_order_id":"MOCK-SHP-1","work_days":["2026-12-04"],"ready_date":"2026-12-07","warnings":["shopee_late"]},{"shopee_order_id":"MOCK-SHP-2","work_days":["2026-12-05"],"ready_date":"2026-12-09","warnings":["shopee_late"]},{"shopee_order_id":"MOCK-SHP-3","work_days":["2026-12-06"],"ready_date":"2026-12-10","warnings":["shopee_missing_deadline"]},{"shopee_order_id":"MOCK-SHP-4","work_days":["2026-12-07"],"ready_date":"2026-12-11","warnings":["shopee_missing_deadline"]}] |
| source invariant: CustomerOrder side rack weight | PASS |  |
| mutation: CustomerOrder side rack weight | PASS | mutated source violates mapped invariant |
| source invariant: CustomerOrder rear rack weight | PASS |  |
| mutation: CustomerOrder rear rack weight | PASS | mutated source violates mapped invariant |
| source invariant: CustomerOrder brace weight | PASS |  |
| mutation: CustomerOrder brace weight | PASS | mutated source violates mapped invariant |
| source invariant: CustomerOrder other weight | PASS |  |
| mutation: CustomerOrder other weight | PASS | mutated source violates mapped invariant |
| source invariant: CustomerOrder stores and summarizes note outside items | PASS |  |
| mutation: CustomerOrder stores and summarizes note outside items | PASS | mutated source violates mapped invariant |
| source invariant: CustomerOrder review conditionally shows escaped submitted note | PASS |  |
| mutation: CustomerOrder review conditionally shows escaped submitted note | PASS | mutated source violates mapped invariant |
| source invariant: CustomerOrder review retains slip reminder and error translation | PASS |  |
| mutation: CustomerOrder review retains slip reminder and error translation | PASS | mutated source violates mapped invariant |
| source invariant: CustomerOrder estimated date labels in both languages | PASS |  |
| mutation: CustomerOrder estimated date labels in both languages | PASS | mutated source violates mapped invariant |
| source invariant: ShopeeOrder rack weights | PASS |  |
| mutation: ShopeeOrder rack weights | PASS | mutated source violates mapped invariant |
| source invariant: ShopeeOrder brace and other weights | PASS |  |
| mutation: ShopeeOrder brace and other weights | PASS | mutated source violates mapped invariant |
| source invariant: ShopeeOrder note is stored and displayed separately | PASS |  |
| mutation: ShopeeOrder note is stored and displayed separately | PASS | mutated source violates mapped invariant |
| source invariant: AdminOrderDashboard capacity is one unit | PASS |  |
| mutation: AdminOrderDashboard capacity is one unit | PASS | mutated source violates mapped invariant |
| source invariant: AdminOrderDashboard missing Shopee deadline has no due-date fallback | PASS |  |
| mutation: AdminOrderDashboard missing Shopee deadline has no due-date fallback | PASS | mutated source violates mapped invariant |
| source invariant: AdminOrderDashboard shows missing deadline explicitly | PASS |  |
| mutation: AdminOrderDashboard shows missing deadline explicitly | PASS | mutated source violates mapped invariant |
| source invariant: AdminOrderDashboard conditionally shows ready date | PASS |  |
| mutation: AdminOrderDashboard conditionally shows ready date | PASS | mutated source violates mapped invariant |
| source invariant: AdminOrderDashboard owner details conditionally render unmasked note | PASS |  |
| mutation: AdminOrderDashboard owner details conditionally render unmasked note | PASS | mutated source violates mapped invariant |
| source invariant: AdminOrderDashboard displays deadline RPC errors | PASS |  |
| mutation: AdminOrderDashboard displays deadline RPC errors | PASS | mutated source violates mapped invariant |
| source invariant: AdminOrderDashboard ready-stock button calls the approved RPC contract | PASS |  |
| mutation: AdminOrderDashboard ready-stock button calls the approved RPC contract | PASS | mutated source violates mapped invariant |
| source invariant: schedule_rpc has transactional migration guard | PASS |  |
| mutation: schedule_rpc has transactional migration guard | PASS | mutated source violates mapped invariant |
| source invariant: CustomerOrder.html has no duplicate function declarations | PASS |  |
| mutation: CustomerOrder.html has no duplicate function declarations | PASS | mutated source violates mapped invariant |
| source invariant: ShopeeOrder.html has no duplicate function declarations | PASS |  |
| mutation: ShopeeOrder.html has no duplicate function declarations | PASS | mutated source violates mapped invariant |
| source invariant: AdminOrderDashboard.html has no duplicate function declarations | PASS |  |
| mutation: AdminOrderDashboard.html has no duplicate function declarations | PASS | mutated source violates mapped invariant |
| mutation: capacity 1.0 to 1.5 | PASS | test output=GRANT; f; ROLLBACK |
| mutation: remove Tuesday closure | PASS | test output=GRANT; f; ROLLBACK |
| mutation: ignore holidays | PASS | test output=INSERT 0 1; f; ROLLBACK |
| mutation: ready date uses two workdays | PASS | test output={"ok": true, "changed_count": 1}; f; ROLLBACK |
| mutation: Shopee deadline workday is not the latest feasible day | PASS | test output={"ok": true, "changed_count": 1}; f; ROLLBACK |
| mutation: Shopee does not warn when best placement is late | PASS | test output={"ok": true, "changed_count": 1}; f; ROLLBACK |
| mutation: Shopee does not use configured lead time | PASS | test output={"ok": true, "changed_count": 1}; f; ROLLBACK |
| mutation: Shopee missing deadline writes due date | PASS | test output={"ok": true, "changed_count": 1}; f; ROLLBACK |
| mutation: new order emits false due-shift event | PASS | test output={"ok": true, "changed_count": 1}; f; ROLLBACK |
| mutation: due-shift event is cleared on repeated replan | PASS | test output={"ok": true, "changed_count": 0}; f; ROLLBACK |
| mutation: due-before-ready remains active while condition holds | PASS | test output={"ok": true, "changed_count": 0}; f; ROLLBACK |
| mutation: pickup cap two to three | PASS | test output=INSERT 0 2; f; ROLLBACK |
| mutation: pickup options allow normal order on full day | PASS | test output=INSERT 0 1; f; ROLLBACK |
| mutation: normal pickup booking blocked at full production load | PASS | test output=DO; f; ROLLBACK |
| mutation: ready-stock pickup gets false capacity conflict | PASS | test output={"ok": true, "changed_count": 0}; f; ROLLBACK |
| mutation: frozen pickup uses stored null readiness | PASS | test output={"ok": true, "changed_count": 0}; f; ROLLBACK |
| mutation: partial Shopee collision checks capacity per original day | PASS | test output={"ok": true, "changed_count": 3}; f; ROLLBACK |
| mutation: customer block can restart inside old span | PASS | test output={"ok": true, "changed_count": 2}; f; ROLLBACK |
| mutation: closed pickup order booking accepted | PASS | test output=DO; f; ROLLBACK |
| mutation: disable freeze | PASS | test output={"ok": true, "changed_count": 7}; f; ROLLBACK |
| mutation: rack weight one | PASS | test output=GRANT; f; ROLLBACK |
| mutation: grant replan to anon | PASS | test output=GRANT; f; ROLLBACK |
| mutation: idempotence changes allocation | PASS | test output={"ok": true, "changed_count": 0}; f; ROLLBACK |
| mutation: anon wrapper accepts ready-stock bypass | PASS | test output=RESET; f; ROLLBACK |
| mutation: ready stock consumes mechanic capacity | PASS | test output={"ok": true, "changed_count": 0}; f; ROLLBACK |
| mutation: deadline RPC accepts non-Shopee orders | PASS | test output=INSERT 0 1; f; ROLLBACK |
| mutation: deadline RPC accepts closed orders | PASS | test output=INSERT 0 1; f; ROLLBACK |
| mutation: deadline RPC accepts null date | PASS | test output=INSERT 0 1; f; ROLLBACK |
| mutation: deadline RPC accepts a past date | PASS | test output=INSERT 0 1; f; ROLLBACK |
| mutation: deadline RPC does not set due_date to the requested date | PASS | test output=INSERT 0 1; f; ROLLBACK |
| mutation: frozen readiness includes past allocations | PASS | test output=INSERT 0 1; f; ROLLBACK |
| mutation: frozen deadline update writes ready_date to orders | PASS | test output={"id": "00000000-0000-0000-0000-000000000937", "due_date": "2026-12-15", "order_id": "M937", "warnings": [], "work_days": [], "ready_date": "2026-12-07", "start_date": null, "shopee_deadline": "2026-12-15"}; f; ROLLBACK |
| mutation: deadline wrapper returns only the legacy payload | PASS | test output=INSERT 0 1; f; ROLLBACK |
| mutation: order submit does not store trimmed note | PASS | test output=GRANT; f; ROLLBACK |
| mutation: Shopee deadline wrapper grants public access | PASS | test output=GRANT; f; ROLLBACK |
| mutation: CustomerOrder.html: CustomerOrder side rack weight | PASS | mutated source violates mapped invariant |
| mutation: CustomerOrder.html: CustomerOrder rear rack weight | PASS | mutated source violates mapped invariant |
| mutation: CustomerOrder.html: CustomerOrder brace weight | PASS | mutated source violates mapped invariant |
| mutation: CustomerOrder.html: CustomerOrder other weight | PASS | mutated source violates mapped invariant |
| mutation: CustomerOrder.html: CustomerOrder stores and summarizes note outside items | PASS | mutated source violates mapped invariant |
| mutation: CustomerOrder.html: CustomerOrder review conditionally shows escaped submitted note | PASS | mutated source violates mapped invariant |
| mutation: CustomerOrder.html: CustomerOrder review retains slip reminder and error translation | PASS | mutated source violates mapped invariant |
| mutation: CustomerOrder.html: CustomerOrder estimated date labels in both languages | PASS | mutated source violates mapped invariant |
| mutation: ShopeeOrder.html: ShopeeOrder rack weights | PASS | mutated source violates mapped invariant |
| mutation: ShopeeOrder.html: ShopeeOrder brace and other weights | PASS | mutated source violates mapped invariant |
| mutation: ShopeeOrder.html: ShopeeOrder note is stored and displayed separately | PASS | mutated source violates mapped invariant |
| mutation: AdminOrderDashboard.html: AdminOrderDashboard capacity is one unit | PASS | mutated source violates mapped invariant |
| mutation: AdminOrderDashboard.html: AdminOrderDashboard missing Shopee deadline has no due-date fallback | PASS | mutated source violates mapped invariant |
| mutation: AdminOrderDashboard.html: AdminOrderDashboard shows missing deadline explicitly | PASS | mutated source violates mapped invariant |
| mutation: AdminOrderDashboard.html: AdminOrderDashboard conditionally shows ready date | PASS | mutated source violates mapped invariant |
| mutation: AdminOrderDashboard.html: AdminOrderDashboard owner details conditionally render unmasked note | PASS | mutated source violates mapped invariant |
| mutation: AdminOrderDashboard.html: AdminOrderDashboard displays deadline RPC errors | PASS | mutated source violates mapped invariant |
| mutation: AdminOrderDashboard.html: AdminOrderDashboard ready-stock button calls the approved RPC contract | PASS | mutated source violates mapped invariant |
| mutation: supabase/schedule_rpc.sql: schedule_rpc has transactional migration guard | PASS | mutated source violates mapped invariant |
| mutation: CustomerOrder.html: CustomerOrder.html has no duplicate function declarations | PASS | mutated source violates mapped invariant |
| mutation: ShopeeOrder.html: ShopeeOrder.html has no duplicate function declarations | PASS | mutated source violates mapped invariant |
| mutation: AdminOrderDashboard.html: AdminOrderDashboard.html has no duplicate function declarations | PASS | mutated source violates mapped invariant |
| rollback removes queue schema and additive columns | PASS |  |
| rollback restores create_customer_order | PASS | definition body matches SQL fixture |
| rollback restores create_shopee_order | PASS | definition body matches SQL fixture |
| rollback restores kmo_day_has_capacity | PASS | definition body matches SQL fixture |
| rollback restores get_schedule_health | PASS | definition body matches SQL fixture |
| rollback restores get_upcoming_queue_density | PASS | definition body matches SQL fixture |
| rollback restores rebuild_production_schedule | PASS | definition body matches SQL fixture |
| rollback restores update_order_status | PASS | definition body matches SQL fixture |
| rollback drops the new Shopee deadline RPC | PASS |  |
| rollback restores the production ACL matrix | PASS |  |
| schedule_rpc.sql runs on a pre-T3 database with bookings stub | PASS | legacy SQL completed without errors |
| legacy schedule_rpc.sql keeps guarded RPCs service-role only | PASS | t |
