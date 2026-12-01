# Prepared GitHub Pages allowlist

This is an inactive publishing preparation. The repository's Pages settings are not changed by these files. Do not enable publishing until the owner approves the migration and the deployed output has been reviewed.

`allowlist.txt` contains explicit POSIX paths only. The copier rejects internal repository areas even if someone adds one to the list. It does not copy directories recursively, so a new runtime asset must be reviewed and added by exact path.

Run the local check with:

```sh
node scripts/pages-allowlist.test.mjs
```

The prepared workflow is `publish.yml.disabled`. To activate later, review its permissions and routes, move it into `.github/workflows/`, and obtain the required owner GO first.
