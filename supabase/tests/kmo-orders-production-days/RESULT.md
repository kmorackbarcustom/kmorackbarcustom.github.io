# KMO orders production_days PostgreSQL 17 tests

6/6 passed, 0 failed.

| Case | Result | Detail |
|---|---|---|
| Missing column added as nullable integer without default | PASS | integer\|YES\|<null> |
| Backup migration applies twice | PASS | second application succeeded |
| MUT removing IF NOT EXISTS is caught | PASS | ERROR:  column "production_days" of relation "orders" already exists |
| T3 propose works after backup migration | PASS | 2026-12-10 |
| T3 place writes production_days on proposed day | PASS | true; 1\|2026-12-10 |
| Existing column type and constraints preserved | PASS | text\|NO\|'legacy'::text |
