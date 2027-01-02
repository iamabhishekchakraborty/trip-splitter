# Trip Splitter

Trip Splitter helps a group track shared expenses in Indian rupees and work out who owes whom. Try it in one browser with local storage, or connect Supabase to share trips across accounts.

## Features

- Create trips and invite people with single-use links. Optionally restrict an invitation to a specific email address.
- Add guests who participate in expenses without signing in.
- Choose a payer and split expenses equally or enter individual shares. Calculations use whole paise.
- Review balances and record settlement payments separately from spending.
- Export expense details and settlement summaries as CSV, or download a paginated PDF.
- Archive completed trips as read-only records and restore them when needed.

## Quick start

Use Node.js 22.13+ on the 22.x line or Node.js 24 LTS with npm.

```sh
npm ci
npm run dev
```

Open [localhost:5173](http://localhost:5173). With no Supabase configuration, the app starts in demo mode. Data stays in that browser. Clearing site data removes it.

## Shared trips

The React app uses Vite and Supabase Auth, PostgreSQL and row-level security. The browser connects directly to Supabase.

1. For local development, install Docker, the Supabase CLI and PostgreSQL client tools. Start Docker and run `supabase start` from the repository root.
2. Install the [schema](supabase/schema.sql) on the local development stack. The command below also runs database integration tests against that stack.

   ```sh
   npm run test:db
   ```

3. Copy [.env.example](.env.example) to `.env.local`. Use the API URL and public anonymous key from `supabase status`. Keep service-role keys, database passwords and other secrets out of Vite variables.

   ```dotenv
   VITE_SUPABASE_URL=http://127.0.0.1:54321
   VITE_SUPABASE_ANON_KEY=your-local-anon-key
   ```

4. Restart `npm run dev`. Request a sign-in link and open the local mail inbox at [127.0.0.1:54324](http://127.0.0.1:54324). Create a trip or follow an invitation.

### Access and privacy

Signing in gives access to trips you own or have joined. Guests appear in the ledger without gaining access to the app. Group rosters show display names. Anyone with an unrestricted active invitation link can use it once, so share it privately.

| Action in an active trip | Member | Owner |
| --- | :---: | :---: |
| View the ledger and download reports | Yes | Yes |
| Record expenses and settlements | Yes | Yes |
| Edit or delete entries you created | Yes | Yes |
| Invite someone as a Member | Requires owner approval after sign-in | Direct |
| Revoke an invitation | Own only | Any |
| Review and decide join requests | No | Yes |
| Manage other people's entries and add guests | No | Yes |
| Change roles, remove users and archive or restore trips | No | Yes |

The original creator remains an Owner until they leave voluntarily. Another Owner must remain. Leaving or losing access preserves financial history. Rejoining with an invitation reconnects the same participant as a Member. Creator protection ends permanently on departure.

Share invitation links privately. An optional email restricts who can use a link. Member invitations reserve a single request when the recipient signs in and uses the link. The requester can check progress on the home screen. Owners review requests in Group access. Trip data stays private until approval.

## Tests

Unit tests work without Docker. Database, REST and browser tests use a disposable local Supabase stack and synthetic accounts. Use the default ports in [supabase/config.toml](supabase/config.toml). Leave port 5173 free so the test runner can start Vite with local Supabase and a simulated Google sign-in.

```sh
npm ci
npx playwright install chromium --only-shell
supabase start
npm run test:all
npm run test:report
```

On a fresh Linux runner, use `npx playwright install --with-deps chromium --only-shell`. On Windows, use `npm.cmd` and `npx.cmd` if PowerShell blocks npm scripts.

| Command | Coverage |
| --- | --- |
| `npm test` | Ledger calculations, validation, storage and formatting |
| `npm run test:db` | Schema, permissions, integrity and concurrent writes |
| `npm run test:e2e` | All [Cucumber scenarios](tests/e2e/features) using Playwright and REST |
| `npm run test:smoke` | Core user journeys |
| `npm run test:api` | REST scenarios |
| `npm run test:visual` | Responsive layout and screenshots |
| `npm run test:all` | Unit, database and end-to-end tests, followed by the production build |

Run `npm run test:db` before focused browser tests on a new stack. Filter scenarios with a tag, for example `npm run test:e2e -- --tags "@participants or @access-control"`. The [HTML report](http://127.0.0.1:4174/) is available while the report server runs. Generated reports stay under `test-results/`. Stop the local stack with `supabase stop` when finished.

## Deployment

Build with `npm run build` and serve `dist/` over HTTPS. Configure the two public Supabase variables before building. Set the Supabase Auth site URL and permitted redirects for the deployed origin, including invitation links. Configure email delivery and verify magic links.

For optional [Google sign-in](https://supabase.com/docs/guides/auth/social-sign-in/auth-google), register the exact JavaScript origin on a Google web client. Enable Google in Supabase Auth with nonce checks on. Set `VITE_GOOGLE_CLIENT_ID` to the public client ID and `VITE_GOOGLE_ORIGIN` to that origin without a trailing slash. On Vercel the origin defaults to HTTPS on `VERCEL_PROJECT_PRODUCTION_URL`. Other origins and builds without a client ID use email only. Keep the client secret in Supabase. Review the public privacy and terms pages for your deployment.

Apply the matching [database schema](supabase/schema.sql) before deploying a frontend that depends on it. The [CI workflow](.github/workflows/release-check.yml) runs against local services. It does not migrate hosted databases.

## Limitations

The installable app caches its shell. Shared data requires a connection. PDF lines containing characters outside the built-in font may render as images. CSV preserves the original text.

## License

[Apache License 2.0](LICENSE)
