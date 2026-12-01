# GitHub Pages exposure: migration options

## Current evidence and recommendation

The November 30 audit reports HTTP 200 responses for internal repository files, including agent handoff/task material, documentation, Supabase source, SQL migrations, and daily records. A branch-root Pages source can expose any file in that publishing directory; `.gitignore` only affects Git's untracked-file handling and does not filter files already tracked or published.

Recommended path: use a GitHub Actions publishing workflow that copies an explicit file allowlist into `_site`, review the artifact, then change the Pages source to GitHub Actions after owner approval. The prepared allowlist and disabled workflow in this repository are examples only; they do not change Pages settings or publish a new deployment.

| Option | Advantages | Trade-offs and failure modes | Assessment |
|---|---|---|---|
| 1. GitHub Actions publishes only an allowlisted `_site` | Keeps application source at the repository root; exact file-level control; can validate output before upload; supports a deliberate route migration. | Workflow and allowlist need review; missing dependencies can break a page; an overly broad list can re-expose internal files; Pages must be switched to Actions. | **Recommended.** Keep exact paths, check local references in allowlisted HTML/JavaScript, and reject protected paths even if added to the list. |
| 2. Move the website into `/site` and publish with Actions | Clear separation between site source and internal project files; convenient as the site grows. | Larger file move; relative links, imports, forms, and external QR/LINE URLs need coordinated updates; branch publishing supports repository root or `/docs`, so `/site` needs Actions. | Good longer-term structure if the website is being reorganized anyway. |
| 3. Build a separate `gh-pages` branch from an allowlist | Published branch contains only static site output; website paths can remain at the domain root. | Requires a controlled build/update process; direct commits or an unsafe sync can copy internal files; branch history and permissions need maintenance. | Viable, but the build must still enforce the same allowlist. |
| 4. Move internal material out of this public repository or make the repository private | Removes internal source from a public repository when moved to a separate private repository; reduces future accidental publication risk. | GitHub Pages on GitHub Free requires a public repository. Paid plans can support Pages from private repositories, but a public Pages site remains publicly accessible even when its source repository is private. Making this repository private can therefore break the current site or still leave published content public, depending on plan and Pages visibility. | Useful as a repository hygiene measure, but not a substitute for a publishing boundary. Confirm the account plan and desired site visibility before choosing it. |

GitHub documents branch publishing from the repository root or `/docs`, and recommends a custom Actions workflow when a build process is needed. GitHub Pages is available on GitHub Free for public repositories; private-source Pages requires an eligible paid plan. GitHub also warns that published Pages sites are publicly available even when their source repository is private, unless an eligible private-publishing configuration is used. See [configuring a publishing source](https://docs.github.com/en/pages/getting-started-with-github-pages/configuring-a-publishing-source-for-your-github-pages-site) and [creating a Pages site](https://docs.github.com/en/pages/getting-started-with-github-pages/creating-a-github-pages-site).

## Paths to preserve

Repository-wide source and documentation searches found these routes and dependencies. The allowlist preserves all tracked root HTML application routes, the booking API helper, payment QR image, and vehicle-intake runtime files. No literal `kmorackbarcustom.github.io` URL targeting a LINE Flex/rich-menu route was found in tracked source during this task; remote LINE configuration is not represented by that search and must be checked by the owner before migration.

| Route or file | Evidence in repository | Why it stays in the prepared allowlist |
|---|---|---|
| `booking.html` | Calendar and booking dashboard links; customer booking entry page | Customer booking URL |
| `calendar.html` | Links to `booking.html`; loads `kmo-booking-api.js` | Calendar URL |
| `kmo-booking-api.js` | Imported by booking and calendar pages | Required client-side booking dependency |
| `payment.jpg` | Referenced by booking page and absolute URL in `CustomerOrder.html` | Payment QR asset |
| `CustomerOrder.html` | References the absolute Pages URL for `payment.jpg` | Customer order URL |
| `ShopeeOrder.html`, `AdminOrderDashboard.html` | `ShopeeOrder.html` links to `AdminOrderDashboard.html` | Existing order/admin route pair |
| `bookingdashboard.html` | Links back to `booking.html`; referred to by internal-proxy comments | Existing booking dashboard route |
| `admin-line-reply.html`, `admin-products.html`, `admin-shop-config.html`, `admin-audit-log.html` | Tracked root application pages; staff console is documented in the project PRD | Preserve existing staff console URLs while the owner reviews remote LINE menus |
| `vehicle-intake/index.html`, `vehicle-intake/history.html` | Pages link between each other and to local styles/images/scripts | Vehicle intake entry and history routes |
| `vehicle-intake/assets/logo.jpg`, `vehicle-intake/src/*` runtime files | Local references/imports from vehicle-intake pages | Required images, styles, Supabase setup, form, history, and PDF code |

`docs/pages-allowlist/allowlist.txt` contains the exact prepared file paths. The copier rejects protected roots including `.git`, environment files, task and handoff files, and all Markdown files, even if listed. SQL setup, README, example configuration, documentation, migrations, function source, scripts, tests, outputs, and pilot directories are intentionally not included. The local test reads allowlisted HTML and JavaScript files and checks existing local `src`, `href`, `action`, import/export, and literal `fetch()` dependencies against the list; this is a static check and needs review for dynamic references.

## Migration and owner gates

1. Review the allowlist against live customer links, QR codes, LINE Flex/rich-menu settings, and every page's local imports. Add only required runtime files.
2. Obtain owner GO to merge/deploy and change the GitHub Pages source. The disabled workflow must remain inactive before this gate.
3. Activate the reviewed workflow and select GitHub Actions as the Pages source. Dispatch the workflow to publish the allowlisted artifact.
4. Inspect the deployed URL: verify each preserved route and dependency, and confirm representative internal paths return 404. Keep this as a separate production verification; local tests do not prove deployed behavior.
5. If choosing a different option, migrate routes and links before removing old paths. Repository-history cleanup is a separate owner decision; removing a file from the current tree does not remove prior Git history.
