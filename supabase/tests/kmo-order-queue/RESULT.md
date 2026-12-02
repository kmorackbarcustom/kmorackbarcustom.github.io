# KMO order queue PostgreSQL results

Dry run uses synthetic order labels only. Existing shopee_deadline values are marked “ค่าเดิม ต้องกรอกใหม่”; results do not confirm ship dates until staff enters current deadlines. Frozen load on 2026-12-02 remains 2 units and is reported without changing it. Schedule health: `[{"reason": "over_capacity", "work_date": "2026-12-02", "over_units": 1.00, "total_units": 2.00, "shopee_units": null, "customer_units": 2.00}]`.

| shopee_order_id | fixture deadline | work_days | ready_date | warnings |
|---|---|---|---|---|
| MOCK-SHP-1 | 2026-12-03 (ค่าเดิม ต้องกรอกใหม่) | 2026-12-04 | 2026-12-07 | shopee_late |
| MOCK-SHP-2 | 2026-12-05 (ค่าเดิม ต้องกรอกใหม่) | 2026-12-05 | 2026-12-09 | shopee_late |
| MOCK-SHP-3 | missing; legacy due 2026-12-03 | 2026-12-06 | 2026-12-10 | shopee_missing_deadline |
| MOCK-SHP-4 | missing; legacy due 2026-12-04 | 2026-12-07 | 2026-12-11 | shopee_missing_deadline |

Replan output: {"ok": true, "changed_count": 4}

## Automated cases

80/80 passed, 0 failed.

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
| customer orders are FIFO | PASS | 2026-12-09 then 2026-12-10 |
| Shopee receives capacity before customer | PASS |  |
| customer outside Shopee collision keeps its position | PASS |  |
| customer due date tracks ready date and due shift event exists | PASS |  |
| Shopee placement does not exceed cap | PASS |  |
| missing Shopee deadline never uses due_date and warns | PASS |  |
| customer position is retained across a closed Tuesday gap | PASS |  |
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
| definer audit trigger writes for orders updater without audit grant | PASS | [{"id":"64061df9-f7f1-47b8-a149-c079abdad91a","order_id":"1a130412-2888-4098-bc5d-16b227b21fea","field":"status","old_value":null,"new_value":"pending","changed_at":"2026-12-02T21:09:41.515796+07:00","actor":"postgres","source":"form"}, {"id":"e3275541-6c2d-4a93-b6d6-3e9fac3bdf87","order_id":"1a130412-2888-4098-bc5d-16b227b21fea","field":"start_date","old_value":null,"new_value":"2026-12-09","changed_at":"2026-12-02T21:09:41.515796+07:00","actor":"postgres","source":"replan"}, {"id":"0be4142d-e5e2-4c82-b46b-74891fcb38c9","order_id":"1a130412-2888-4098-bc5d-16b227b21fea","field":"due_date","old_value":null,"new_value":"2026-12-12","changed_at":"2026-12-02T21:09:41.515796+07:00","actor":"postgres","source":"replan"}, {"id":"425d8d1e-75a3-4129-81ee-5e0d1b13329a","order_id":"1a130412-2888-4098-bc5d-16b227b21fea","field":"ready_date","old_value":null,"new_value":"2026-12-12","changed_at":"2026-12-02T21:09:41.515796+07:00","actor":"postgres","source":"replan"}, {"id":"1c2d4fee-07d7-48eb-a859-e37c1294acad","order_id":"1a130412-2888-4098-bc5d-16b227b21fea","field":"unit","old_value":null,"new_value":"1.0","changed_at":"2026-12-02T21:09:41.515796+07:00","actor":"postgres","source":"replan"}, {"id":"74e3518d-d2ef-4140-8c00-d48aec86c1bb","order_id":"1a130412-2888-4098-bc5d-16b227b21fea","field":"start_date","old_value":"2026-12-09","new_value":"2026-12-10","changed_at":"2026-12-02T21:09:41.742047+07:00","actor":"postgres","source":"replan"}, {"id":"8f53dee7-4ff3-4e79-9c41-d4379c3e1dd8","order_id":"1a130412-2888-4098-bc5d-16b227b21fea","field":"due_date","old_value":"2026-12-12","new_value":"2026-12-13","changed_at":"2026-12-02T21:09:41.742047+07:00","actor":"postgres","source":"replan"}, {"id":"87357acd-9499-4e4e-b7a9-a85f03439135","order_id":"1a130412-2888-4098-bc5d-16b227b21fea","field":"ready_date","old_value":"2026-12-12","new_value":"2026-12-13","changed_at":"2026-12-02T21:09:41.742047+07:00","actor":"postgres","source":"replan"}, {"id":"273299b1-faa8-4153-abde-cde6b8bf3f1e","order_id":"1a130412-2888-4098-bc5d-16b227b21fea","field":"status","old_value":"pending","new_value":"in_progress","changed_at":"2026-12-02T21:09:42.10165+07:00","actor":"postgres (limited_writer)","source":"unknown"}] |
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
| queue move past reserved pickup day creates conflict without deleting appointment | PASS |  |
| unknown items warn and use 0.5 units; early request creates event | PASS |  |
| resolved warnings receive timestamp on later replan | PASS |  |
| service submit accepts ready stock and returns same-day readiness | PASS |  |
| non-pickup order gets no options | PASS |  |
| audit trigger records changed delivery type | PASS | 1 |
| synthetic production-like dry run completed | PASS | [{"shopee_order_id":"MOCK-SHP-1","work_days":["2026-12-04"],"ready_date":"2026-12-07","warnings":["shopee_late"]},{"shopee_order_id":"MOCK-SHP-2","work_days":["2026-12-05"],"ready_date":"2026-12-09","warnings":["shopee_late"]},{"shopee_order_id":"MOCK-SHP-3","work_days":["2026-12-06"],"ready_date":"2026-12-10","warnings":["shopee_missing_deadline"]},{"shopee_order_id":"MOCK-SHP-4","work_days":["2026-12-07"],"ready_date":"2026-12-11","warnings":["shopee_missing_deadline"]}] |
| mutation: capacity 1.0 to 1.5 | PASS | test output=GRANT; f; ROLLBACK |
| mutation: remove Tuesday closure | PASS | test output=GRANT; f; ROLLBACK |
| mutation: ignore holidays | PASS | test output=INSERT 0 1; f; ROLLBACK |
| mutation: ready date uses two workdays | PASS | test output={"ok": true, "changed_count": 1}; f; ROLLBACK |
| mutation: Shopee does not place backward | PASS | test output={"ok": true, "changed_count": 1}; f; ROLLBACK |
| mutation: due shift is not emitted | PASS | test output={"ok": true, "changed_count": 2}; f; ROLLBACK |
| mutation: pickup cap two to three | PASS | test output=INSERT 0 2; f; ROLLBACK |
| mutation: fully loaded day still accepts pickup | PASS | test output=INSERT 0 1; f; ROLLBACK |
| mutation: disable freeze | PASS | test output={"ok": true, "changed_count": 7}; f; ROLLBACK |
| mutation: rack weight one | PASS | test output=GRANT; f; ROLLBACK |
| mutation: grant replan to anon | PASS | test output=GRANT; f; ROLLBACK |
| mutation: idempotence changes allocation | PASS | test output={"ok": true, "changed_count": 0}; f; ROLLBACK |
| mutation: anon wrapper accepts ready-stock bypass | PASS | test output=RESET; f; ROLLBACK |
| mutation: ready stock consumes mechanic capacity | PASS | test output={"ok": true, "changed_count": 0}; f; ROLLBACK |
| rollback removes queue schema and additive columns | PASS |  |
| rollback restores create_customer_order | PASS | definition body matches production reference |
| rollback restores create_shopee_order | PASS | definition body matches production reference |
| rollback restores kmo_day_has_capacity | PASS | definition body matches production reference |
| rollback restores get_schedule_health | PASS | definition body matches production reference |
| rollback restores get_upcoming_queue_density | PASS | definition body matches production reference |
| rollback restores rebuild_production_schedule | PASS | definition body matches production reference |
| rollback restores update_order_status | PASS | definition body matches production reference |
