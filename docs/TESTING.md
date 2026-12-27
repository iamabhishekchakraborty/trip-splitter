# Trip Splitter automated testing

## Where this came from

The December 2026 Goa 2027 walkthrough used three browser profiles and 24 manual checks. It found problems that arithmetic tests could not see, including an admin's Remove button on an owner, a stale open tab after removal and archived groups that still accepted writes. The original notes are local to the developer who ran the walkthrough. This guide, the feature files and the assertions are the portable record.

The pushed checkpoint was `fb7b9b0` on `feature/trip-splitter-revamp`. Batch 1 restricted roles, locked archived groups and added access rechecks. Batch 0 adds repeatable checks for that work and future changes. Batch 2 covers participation and accounting, Batch 3 validation and feedback, Batch 4 reporting and layout. The suite makes no registration-provider decision.

**Routine workflow** — run focused checks while developing, run the regression suite before sign-off, and use human review for new interactions, design and exploratory cases. Add a repeatable check for each reproducible bug. A successful run covers the selected assertions only.

## First run on Windows

Use the repository root in PowerShell. Use Node 22.13+ on the 22.x line, or Node 24 LTS. CI uses Node 22. Install Docker Desktop with Linux containers, the Supabase CLI and the PostgreSQL client tools. Ensure `psql` is on PATH. Use an isolated local development stack and a trusted network. The CLI may expose local ports and print local secrets. Keep its status output private.

```powershell
node --version
npm.cmd --version
docker info
supabase --version
psql --version
npm.cmd ci
npx.cmd playwright install chromium --only-shell
supabase start
npm.cmd run test:all
npm.cmd run test:report
```

On macOS or Linux use `npm` and `npx`. On a fresh Linux runner use `npx playwright install --with-deps chromium --only-shell`. No hosted keys, cloud login, real email, Selenium server or .env edits are needed. The initial browser and Docker image downloads need internet access. Run installs before starting your normal Vite process because npm ci recreates node_modules.

Open [the report](http://127.0.0.1:4174/) after the command prints its URL. Ctrl+C stops only the report server. Start it again after a new run. When finished with all local development, `supabase stop --project-id trip-splitter` stops this stack while retaining its volumes. Tests leave an already-running developer server and stack alone.

On later visits start Docker, run `supabase start` and `npm.cmd run test:all`. Repeat npm ci after a lockfile change and install the browsers again after a Playwright upgrade. The full suite applies the current schema to the **local development database**. Use disposable local data. Your hosted Supabase project is a separate release step.

## Choose the smallest useful check

| Command | Scope |
| --- | --- |
| `npm test` or `npm run test:unit` | Node ledger, paise rounding, validation, storage, stale settlements and CSV escaping. No containers. |
| `npm run test:db` | Install schema transactionally, exercise SQL permissions, both invitation definitions, ledger, participant lifecycle, privacy and concurrent demotions. Requires local Supabase. |
| `npm run test:smoke` | Four high-value browser and REST journeys tagged @smoke. |
| `npm run test:api` | Scenarios tagged @api with ordinary user access tokens. No browser launches. |
| `npm run test:visual` | 390 and 1280 pixel layout checks, screenshots, and comparison when a local baseline exists. |
| `npm run test:e2e` | All normal Gherkin scenarios, including @api and @visual. |
| `npm run test:regression` | Unit, database and normal Gherkin suites in order. |
| `npm run test:all` | Regression followed by the normal production build. Stops on failure. |
| `npm run test:known` | Optional outstanding examples. Zero scenarios are expected after Batch 3. |
| `npm run test:report` | Serve the latest normal HTML report on loopback. Append `-- known` for the known-defect report. |

Run test:db first after a schema change or fresh stack when using a focused command. Browser and REST suites require the local Auth, REST, database and Mailpit endpoints. Run one process per checkout at a time. Each normal run replaces the previous normal report. Refresh the open viewer after the run to load the new HTML.

```powershell
# Quote tags in PowerShell. Combine them using Cucumber expressions.
npm.cmd run test:e2e -- --tags '@batch1'
npm.cmd run test:e2e -- --tags '@auth or @exports'
npm.cmd run test:e2e -- --name 'Revocation takes effect'
npm.cmd run test:e2e -- --tags '@batch2 or @exports'
npm.cmd run test:e2e -- --tags '@batch3'
npm.cmd run test:e2e -- --tags '@batch4 or @auth'
```

Check the scenario count and failures in the output. A typo in a filter can select zero scenarios. Cucumber uses one worker and no retries. There is no automatic retry masking an intermittent failure.

### Watch a test or change browser

```powershell
npx.cmd playwright install chromium
$env:HEADED = '1'
npm.cmd run test:smoke
Remove-Item Env:HEADED

npx.cmd playwright install firefox
$env:E2E_BROWSER = 'firefox'
npm.cmd run test:e2e
Remove-Item Env:E2E_BROWSER
```

Use `webkit` in both commands for WebKit. Chromium headless is the default and the CI target. Other engines require their own installation and validation. Phone widths in Chromium test responsive layout, not physical devices.

## How the layers work

| File | Responsibility |
| --- | --- |
| [package.json](../package.json) and package-lock.json | Test scripts and locked development dependencies. Cucumber 13.3.0 pinned semver 7.8.5. A scoped npm override selects the patched 7.x version for GHSA-rfgr-cjwv-66j6. Revisit on Cucumber upgrades and rerun npm audit. |
| [cucumber.mjs](../cucumber.mjs) | Gherkin discovery, step imports, tags, timeouts via support code, reporting and isolation between profiles. |
| [features](../tests/e2e/features) | Behaviour expressed as Given, When and Then scenarios. |
| [support.mjs](../tests/e2e/support.mjs) | Cucumber World per scenario, account and page helpers, hooks, diagnostics and teardown. |
| [local.mjs](../tests/e2e/local.mjs) | Readiness, Vite lifecycle, Auth, Mailpit, REST client and narrowly scoped fixture cleanup. |
| [steps](../tests/e2e/steps) | Browser actions and assertions, REST contracts, downloads, known defects. |
| [database.mjs](../tests/database.mjs) and [SQL fixtures](../supabase/manual-tests) | Database roles, transaction boundaries, negative cases, concurrent writes. |
| [ledger.test.js](../tests/ledger.test.js) | Fast deterministic business logic tests. |
| [release-check.yml](../.github/workflows/release-check.yml) | GitHub Actions checks and short-lived reports. |

Cucumber JS owns scenario discovery, hooks and reports. Playwright drives browsers and supplies retrying locator assertions. Node fetch exercises Supabase Auth and PostgREST directly. csv-parse reads downloaded CSVs. The development dependency pdfjs-dist reads the actual PDF downloads and requires Node 22.13+ or Node 24. It stays outside the app bundle. A second browser driver or test runner would duplicate these responsibilities. Use the npm scripts rather than playwright test. No runtime application dependency is required.

### Startup, data and trust boundaries

1. The database runner uses psql at 127.0.0.1:54322. Its SQL fixtures roll back. The two-connection race requires committed data and removes its UUID-named group in a finally block. Schema changes persist locally.
2. BeforeAll reads the local Supabase CLI JSON without printing it. It checks the API at 127.0.0.1:54321, the ledger function and Mailpit at 127.0.0.1:54324. The project in supabase/config.toml uses localhost:5173 for email redirects. Leave that port free for an automatic Vite server with env-file loading disabled. A running Vite server can be reused when its transformed Supabase module contains the local URL and CLI anon key. Stop an incompatible server first.
3. Each scenario gets a random 16-hex suffix. Trip names look like `Goa <id>` and accounts like `e2e-<id>-rahul@example.test`. These are synthetic fixtures unrelated to the original manual Goa 2027 group. Each actor has an isolated browser context. Service workers are blocked. External requests fail the scenario, except the Fontshare stylesheet, which gets empty local CSS for deterministic offline fonts.
4. Only the Node fixture helper uses the local service-role key, to provision confirmed accounts with random passwords. It signs in normally and uses the user's access token for RPC calls. The actor's session is loaded into a fresh context under the local Supabase storage key. The admin credential never goes to Vite or a browser. If the local API host or auth storage scheme changes, review the storage key in support.mjs.
5. The @auth journey exercises actual sign-in in clean browser sessions. A returning user requests a link. A new invitee signs up through the email flow. The suite looks up the exact Mailpit recipient, checks verification and redirect origins, and opens the link in a second tab while keeping the original tab alive. No live SMTP is used.
6. After each scenario the suite captures failure evidence, closes browser contexts, deletes expenses before their participants, removes only the matching trip and generated profiles and accounts, and deletes exact matching Mailpit IDs. An empty ID set never issues a delete. Failures in cleanup fail the run. AfterAll closes Playwright and only the Vite server the suite started.

A killed process can bypass teardown. Inspect local rows before any recovery. Never reset a shared database or clear a shared mailbox to clean a test. For the local SQL editor, the following read-only checks list potential leftovers.

```sql
select id, name, created_by from trips where name ~ '^(Goa|Private) [a-f0-9]{16}$';
select id, email from auth.users where email ~ '^e2e-[a-f0-9]{16}-[a-z]+@example[.]test$';
select user_id, email from user_profiles where email ~ '^e2e-[a-f0-9]{16}-[a-z]+@example[.]test$';
```

For an interrupted run, match the exact suffix, creator and addresses first. The exported cleanup function in local.mjs takes that one ID and the exact email array. Review the rows before invoking it from a one-off local Node script. The SQL cleanup is transactional. Mailpit cleanup follows separately.

## Coverage map

The original checks now span multiple layers. Keep these references current as scenarios move.

| Original walkthrough | Automated evidence |
| --- | --- |
| 1–5 · Returning sign-in, create group, invite, join, privacy | invitations.feature covers Mailpit sign-in, owner creation, wrong account, correct account, duplicate use, hidden email/token and logout. SQL checks expired and revoked tokens. |
| 6–7 · Isolation and names | access.feature and privacy.sql check role-scoped reads and invisible ledgers. invitations.feature changes the name in the group. participants.feature checks a home-page save across two trips. |
| 8–12 · Expense lifecycle and settlement | ledger.feature checks adding, creator vs owner controls, edit, delete, custom split rejection and correction, balances across accounts and one settlement. feedback.feature checks rejected adds and edits, focus and recovery. ledger.sql tests failed writes and stale balances. |
| 13–16 · Roles and invitations | access.feature checks promotion and REST denials. access.sql covers co-owners, peer admins, last owner, owner-only invitations and old links. invitations.feature checks mismatched email, replay and existing memberships. |
| 17–19 · Removal and revocation | access.feature leaves a second account open, removes it, dispatches focus, and verifies the notice, empty home page and denied REST reads and writes. The SQL suite independently checks permission enforcement. |
| 20 · Former participant in new expenses | participants.feature covers removal with and without history, settling a former member and rejoining. participants.sql checks stale writes, guest eligibility, collisions and archived names. |
| 21–23 · Archive and restore | access.feature checks UI restrictions and retained spending. access.sql tries archived writes including guest names, role changes, invitations, expenses and settlements. |
| 24 · Downloads | ledger.feature verifies filenames, CSV fields, settlement status, account privacy, PDF text, size, page bounds, repeated headings and entry counts. |

### Batch 2 regression checks

Three previously failing examples now run in [participants.feature](../tests/e2e/features/participants.feature). A fourth removes a debtor, pays the outstanding balance and rejoins with the same account. The fixture uses a fresh invitation. Check that history stays linked and only one participant is selectable.

The export smoke scenario uses INR 10,000 and INR 6,000 in expenses and a transfer of INR 2,000. Each person has an INR 8,000 share and zero net. Compare the individual spending and transfer columns in the summary CSV and the downloaded PDF text.

### Batch 3 regression checks

[feedback.feature](../tests/e2e/features/feedback.feature) promotes the missing-description example into normal regression. It counts POST requests to the save RPC, checks that whitespace fails, verifies focus and preserved data, and confirms one trimmed entry after correction. A second scenario checks simultaneous errors and an invalid edit against the stored ledger. The manual split scenario in ledger.feature checks the inline total error. Unit cases cover missing or stale payers, precision, explicit zero shares and exact sums.

The navigation scenarios check the owner's list before and after another account accepts an invitation, and the member's list after a settlement. Existing access tests also check promotion, removal, lost access, archive and restore messages. Group notices expire after eight seconds. Assert them immediately after the action. No test depends on waiting for that timeout.

### Batch 4 regression checks

Run the @batch4 or @auth filter above. The smoke download must be a single page under 100,000 bytes, contain searchable names, amounts and descriptions, and have no page image. PDF.js checks each page number, text bounds and privacy. Each export scenario attaches its generated PDF to the Cucumber report. The report uses synthetic accounts and trip names.

The longer example uses an owner, a member and an admin, a long mixed-script display name, and twelve expenses of INR 12,345. It checks the total INR 1,48,140, suggested payments, one copy of every expense, split amounts and continuation headings. Browser fallback images are expected for lines containing unsupported glyphs. Text extraction cannot verify their visual appearance. Review the PDF attachments if fonts or wrapping change.

The same example checks content width and chip height at 360, 768 and 1280 CSS pixels. The existing @visual screenshots remain at 390 and 1280. The Mailpit invitation scenario checks full opacity and the local 24-hour timestamp in used history. Unit tests cover signed amounts, Indian grouping, calendar dates and filename dates.

### Known defects

There are no remaining scenarios tagged @known after Batch 3. Running `npm.cmd run test:known` now selects zero scenarios. This count covers tracked examples only. For a new reproducible defect, add an @known scenario with the desired outcome and verify the assertion fails for the expected reason.

When a defect is fixed, move its scenario out of the feature tagged @known into the relevant normal feature. Preserve the assertions, relocate step definitions as appropriate, run the focused profile and full regression, then update this table. Check that a failure is the expected assertion, not a broken fixture.

## Reports and visual checks

- Local results are ignored by Git. HTML includes scenario names, step outcomes and screenshot attachments. JUnit XML works with CI consumers. Default output is test-results/report.html and junit.xml. Known examples use known.html and known.xml.
- Failure screenshots mask common invite fields and notification banners. Treat reports as private because diagnostics can still contain test identifiers or URLs. For local trace debugging set `$env:E2E_TRACE = '1'` and rerun a failing scenario. Open a failed-context zip with `npx.cmd playwright show-trace <path>`. Clear the variable afterwards. Traces can include session data and are excluded from artifact uploads.
- Run `npm.cmd run test:visual` and inspect both PNGs in test-results. The browser first checks live content for horizontal overflow and button bounds. It then replaces volatile account, trip and date values for screenshots only. Without approved images the test checks layout and records screenshots.
- To accept both screenshots for this machine after review, run `npm.cmd run test:visual:approve`. This overwrites both local approved images. Repeat test:visual for exact PNG comparison. A mismatch attaches both images to the HTML report. Baselines are split by OS, browser and width, and ignored by Git. Font, scale or browser updates can change pixels. Never approve just to clear a failure. CI starts without these local baselines and performs geometry checks and screenshot capture.
- The report server binds to 127.0.0.1:4174 and serves only the selected HTML. Download files are read from Playwright's temporary storage and disappear when the context closes.

## CI and release

Every push and PR runs npm ci, unit tests, production build, a disposable Supabase stack and database tests on Ubuntu. Branch pushes add @smoke. PRs, pushes to main and manually dispatched workflows run the normal Gherkin profile. Superseded runs of the same event and ref are cancelled. The timeout is 25 minutes. HTML and JUnit artifacts are retained for three days. No hosted project secrets or deployment steps are used. The known-defect profile stays opt-in.

CI consumes the repository owner's Actions allowance. Check actual usage before expanding the browser matrix. A local run does not consume Actions minutes. Confirm the first hosted run in the Actions tab after pushing.

Before a release, review changes to the actual production Auth redirect configuration, real email delivery, deployment, installed PWA behaviour, device interaction, accessibility, visual readability, long reports and any new user journey. A local fixture run cannot verify those conditions. Never point this suite at a deployed project.

## Adding a scenario

1. Write a short example in a feature file using an existing Background where appropriate. Reuse steps and give the scenario one observable goal. Use @smoke for essential journeys, @api for REST-only tests and @visual for responsive checks.
2. Add missing steps in tests/e2e/steps. Use ordinary async functions so Cucumber binds the scenario World. Use this.actor, this.join, this.open, this.home and this.address for fixture isolation. Keep setup and teardown paired if adding additional trips, addresses, buckets or services.
3. Use Playwright roles, exact labels and scoped locators. Assert a positive loaded state before absence. Await the UI change or a specific network response. Avoid arbitrary sleeps. For security rules, verify both UI restrictions and a direct REST or SQL denial with the correct reason.
4. Reproduce the original failure first, implement the change, verify the targeted scenario and run test:all. Review reports and keep the test with the fix. Do not log keys, authentication links, passwords, whole auth responses or browser storage.
5. When invitation-only onboarding lands, adapt the owner bootstrap and first-sign-in fixture. Keep user-facing onboarding coverage separate from fixture provisioning.

## Troubleshooting

| Symptom | First check |
| --- | --- |
| PowerShell blocks npm.ps1 | Use npm.cmd and npx.cmd. Quote tags beginning with @. |
| Supabase status or psql fails | Check Docker, project root, CLI version, PATH and ports 54321, 54322 and 54324. Start Supabase and rerun test:db. |
| Port 5173 target rejected | Stop the conflicting dev server or use the local CLI anon key and local API URL. Leave the hosted .env unchanged. |
| Browser executable missing | Repeat Playwright install for the selected engine. Headed Chromium needs the full browser. |
| No message or login failed | Inspect local Mailpit, redirects and rate-limit responses. Wait for a local limit to clear instead of retrying repeatedly. |
| A visual comparison fails | Inspect both images, layout and environment changes before approving. |
| A CI-only failure occurs | Download the workflow report, compare CLI and Node versions, and reproduce with a clean local stack and free port 5173. |
