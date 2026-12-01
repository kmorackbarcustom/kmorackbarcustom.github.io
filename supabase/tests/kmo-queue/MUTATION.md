# Mutation test expectations

`run.mjs` applies database-only mutations after the standard cases. Each `MUT` row passes only when the named invariant has become false under its mutant: `cap_normal=4` invalidates S1, `small_max_jobs_per_day=4` invalidates S3, `lead_days=0` invalidates the S4 lead guard, dropping confirmation would invalidate S2 (the control currently expects rejection), and granting anon execute invalidates S8. Mutations run only in the disposable PostgreSQL instance and are not applied to migration files.
