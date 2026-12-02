# Mutation checks

14/14 mutants made their mapped invariant fail.

| Mutation | Result | Test evidence |
|---|---|---|
| capacity 1.0 to 1.5 | RED | test output=GRANT; f; ROLLBACK |
| remove Tuesday closure | RED | test output=GRANT; f; ROLLBACK |
| ignore holidays | RED | test output=INSERT 0 1; f; ROLLBACK |
| ready date uses two workdays | RED | test output={"ok": true, "changed_count": 1}; f; ROLLBACK |
| Shopee does not place backward | RED | test output={"ok": true, "changed_count": 1}; f; ROLLBACK |
| due shift is not emitted | RED | test output={"ok": true, "changed_count": 2}; f; ROLLBACK |
| pickup cap two to three | RED | test output=INSERT 0 2; f; ROLLBACK |
| fully loaded day still accepts pickup | RED | test output=INSERT 0 1; f; ROLLBACK |
| disable freeze | RED | test output={"ok": true, "changed_count": 7}; f; ROLLBACK |
| rack weight one | RED | test output=GRANT; f; ROLLBACK |
| grant replan to anon | RED | test output=GRANT; f; ROLLBACK |
| idempotence changes allocation | RED | test output={"ok": true, "changed_count": 0}; f; ROLLBACK |
| anon wrapper accepts ready-stock bypass | RED | test output=RESET; f; ROLLBACK |
| ready stock consumes mechanic capacity | RED | test output={"ok": true, "changed_count": 0}; f; ROLLBACK |
