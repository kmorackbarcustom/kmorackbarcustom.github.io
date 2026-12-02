# Mutation checks

25/25 mutants made their mapped invariant fail.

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
