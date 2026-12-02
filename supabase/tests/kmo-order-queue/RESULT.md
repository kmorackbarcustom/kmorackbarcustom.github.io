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

107/107 passed, 0 failed.

| Case | Result | Detail |
|---|---|---|
| migration applies twice | PASS |  |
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
| definer audit trigger writes for orders updater without audit grant | PASS | [{"id":"a8086c94-501c-4418-9311-575f1c8dfaca","order_id":"c62088af-59f4-4276-9405-b7bd1755d161","field":"status","old_value":null,"new_value":"pending","changed_at":"2026-12-02T22:38:28.417544+07:00","actor":"postgres","source":"form"}, {"id":"326d3fde-9a50-444c-ab6e-42ef6107c7b4","order_id":"c62088af-59f4-4276-9405-b7bd1755d161","field":"start_date","old_value":null,"new_value":"2026-12-09","changed_at":"2026-12-02T22:38:28.417544+07:00","actor":"postgres","source":"replan"}, {"id":"09ea86b4-2e9e-49fb-9620-2ff018a2c549","order_id":"c62088af-59f4-4276-9405-b7bd1755d161","field":"due_date","old_value":null,"new_value":"2026-12-12","changed_at":"2026-12-02T22:38:28.417544+07:00","actor":"postgres","source":"replan"}, {"id":"c4bd476a-8920-405c-b8ad-e2d59bcbb5ed","order_id":"c62088af-59f4-4276-9405-b7bd1755d161","field":"ready_date","old_value":null,"new_value":"2026-12-12","changed_at":"2026-12-02T22:38:28.417544+07:00","actor":"postgres","source":"replan"}, {"id":"6dfa5ceb-dbff-4e08-bd74-77a5975d8fa0","order_id":"c62088af-59f4-4276-9405-b7bd1755d161","field":"unit","old_value":null,"new_value":"1.0","changed_at":"2026-12-02T22:38:28.417544+07:00","actor":"postgres","source":"replan"}, {"id":"796b2ba3-4bcf-40ed-b1ab-ee0766f7211b","order_id":"c62088af-59f4-4276-9405-b7bd1755d161","field":"start_date","old_value":"2026-12-09","new_value":"2026-12-10","changed_at":"2026-12-02T22:38:28.652566+07:00","actor":"postgres","source":"replan"}, {"id":"5f9b8c88-da75-4f4b-99be-a1a214e965ca","order_id":"c62088af-59f4-4276-9405-b7bd1755d161","field":"due_date","old_value":"2026-12-12","new_value":"2026-12-13","changed_at":"2026-12-02T22:38:28.652566+07:00","actor":"postgres","source":"replan"}, {"id":"e74641f4-496a-4457-a599-59c74adfd366","order_id":"c62088af-59f4-4276-9405-b7bd1755d161","field":"ready_date","old_value":"2026-12-12","new_value":"2026-12-13","changed_at":"2026-12-02T22:38:28.652566+07:00","actor":"postgres","source":"replan"}, {"id":"a934e790-bc0f-4a8e-a3e9-f9ba0c531696","order_id":"c62088af-59f4-4276-9405-b7bd1755d161","field":"status","old_value":"pending","new_value":"in_progress","changed_at":"2026-12-02T22:38:29.021376+07:00","actor":"postgres (limited_writer)","source":"unknown"}] |
| events and audit RLS grants are restricted | PASS |  |
| new RPC grant matrix is service-role only and legacy execute grants remain | PASS |  |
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
| rollback removes queue schema and additive columns | PASS |  |
| rollback restores create_customer_order | PASS | definition body matches SQL fixture |
| rollback restores create_shopee_order | PASS | definition body matches SQL fixture |
| rollback restores kmo_day_has_capacity | PASS | definition body matches SQL fixture |
| rollback restores get_schedule_health | PASS | definition body matches SQL fixture |
| rollback restores get_upcoming_queue_density | PASS | definition body matches SQL fixture |
| rollback restores rebuild_production_schedule | PASS | definition body matches SQL fixture |
| rollback restores update_order_status | PASS | definition body matches SQL fixture |
