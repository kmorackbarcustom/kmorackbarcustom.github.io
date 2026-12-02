# Prepared GitHub Pages allowlist

This is an inactive publishing preparation. The repository's Pages settings are not changed by these files. Do not enable publishing until the owner approves the migration and the deployed output has been reviewed.

`allowlist.txt` contains explicit POSIX file paths only. The copier rejects internal repository roots (including `.git`), environment files, task and handoff files, and Markdown files even if someone adds them to the list. It does not copy directories recursively or infer dependencies, so review each runtime asset and add its exact path. `pages-allowlist.test.mjs` checks local references in allowlisted HTML and JavaScript files against the list.

Run the local check with:

```sh
node scripts/pages-allowlist.test.mjs
```

The prepared workflow is `publish.yml.disabled`. To activate later, review its permissions and routes, move it into `.github/workflows/`, and obtain the required owner GO first.
