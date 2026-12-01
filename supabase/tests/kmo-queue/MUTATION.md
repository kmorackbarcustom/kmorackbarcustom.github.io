# Mutation results

`run.mjs` injects each mutant into the disposable PostgreSQL instance, checks that the invariant breaks, then reapplies the canonical migration. All requested regression mutations were detected (the mutant caused the failure mode shown below):

| Finding | Result | Mutant evidence |
|---|---|---|
| 1. Small-job exclusion uses `pa.order_id` | PASS / red | With an unrelated 3-unit cashbar and the moved small order excluded, mutant returned `allowed=true`; expected capacity rejection. |
| 2. Move destination accepts `to` and `to_day` | PASS / red | Removing the `to` fallback made a move supplied with `to` fail due to null destination. |
| 3. Shopee channel normalization | PASS / red | Restoring raw lowercase channel handling made Shopee placement fail at the normal 3-unit cap despite the 4-unit Shopee cap. |
| 4. New placement requires pending status | PASS / red | Removing the guard let a cancelled order place successfully. |
| 5. Null inputs and due date are rejected | PASS / red | Removing guards let `check_day(NULL,...)` and a placement with no due date succeed. |
| 6. Move source and destination validation | PASS / red | Removing source guards let `from=2026-12-13` move an allocation actually on `2026-12-14`. |
| 9. Shopee small-rule config | PASS / red | With config `0`, removing the switch still rejected the Shopee order under the small-job rule despite capacity 4. |
| 10. Configured closed weekday | PASS / red | With `closed_dow_2=1`, removing the closed-day branch returned Tuesday as allowed. |

The suite also retains confirmation and RPC-ACL mutation probes. Mutation tests use only the temporary local PostgreSQL instance; they do not apply migrations to a shared database.
