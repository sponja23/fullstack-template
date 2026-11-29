# Backend Package — Node + tRPC + Drizzle Conventions

## Stack

- Node ESM TypeScript, run through `tsx` in development and emitted with Vite+.
- tRPC with `superjson`; each principal owns a procedure and router.
- Drizzle ORM over Postgres through `node-postgres`.
- better-auth for credentials, sessions, organizations, administration, and API keys.
- Zod at boundaries; `@repo/logger` and `@repo/telemetry` for observability.
- Vitest against a real Postgres: one source per run and a fresh clone per suite.

## Architecture

### Source layout

`src/` holds a closed set, each entry named for its role: `app.ts`, `index.ts`, `auth/`, `db/`, `errors/`, `lib/`, `ports/`, `resources/`, and `trpc/`. New code goes inside one of them, by the first test it passes:

1. It extends `auth/`, `db/`, `errors/`, or `trpc/`, such as a procedure builder, a column helper, or an error base: that folder.
2. It is a port whose interface mentions no domain type: `ports/<name>.port.ts`.
3. It is pure code a second folder needs: `lib/`.
4. Anything else: `resources/<name>/`, with or without a router.

Adding an entry to the set takes an edit to this list and an ADR in the same PR.

Only `app.ts` and `index.ts` import from `resources/` from outside it, so a table, an error base, or a port never depends on the domain.

A port file holds the interface, its boundary schema, and a stand-in adapter that needs no vendor package, as `ports/email-sender.port.ts` holds `LoggingEmailSender`. A port that needs a second file becomes `ports/<capability>/`. An adapter that needs a vendor package lives in the app that constructs it as `<impl>-<name>.adapter.ts`, or in its own package once two apps need it. A port whose interface takes a resource's types lives in that resource. Fakes that only tests use live under `test/`.

A `lib/` module holds only functions, constants, Zod schemas, and types, and imports nothing from `src/`. Whatever `buildApp` constructs or a test substitutes is a port or a resource instead. A module stays beside its consumer until a second folder needs it.

### Controller–Service–Repository

Each domain resource lives under `src/resources/<resource>/` with up to three layers:

- Repository (`*.repository.ts`) is the only layer touching the database. It extends `DatabaseRepository`. A method that must run in a transaction takes `tx: Transaction`; one sometimes called in one takes `executor: DatabaseExecutor = this.database`. The repository translates database signals only it can decode into domain errors. Method names carry absence semantics: `find*`/`resolve*` ask and return a total value, while `require*` asserts and throws; add a `require*` only when every caller of the asking form already performs the same throw.
- Service (`*.service.ts`) owns domain logic and orchestrates repositories. It opens transactions with the injected `TransactionRunner` (`db/transaction.ts`) and registers post-commit work with `scope.afterCommit`.
- Router (`*.<principal>.router.ts`) validates with a `@repo/protocol` input schema, calls one service method, and returns the result. Declare builders with `satisfies <Principal>RouterBuilder<Deps>`.

Split repositories by table and owner; group by feature at the service and router layers.

For an update that returns no row, read the `WHERE` clause before assigning meaning: an identity-only predicate means the row is gone and the repository may assert that domain error, while a guarded predicate conflates absence with a guard that fired and must remain an asking operation for its caller to interpret.

Capabilities owned by better-auth are used directly. When auth configuration needs application data, inject a predicate or port instead of querying inside `buildAuth`. Invitation delivery through `EmailSender` is the local example. A read-only model over auth tables is acceptable when no API exposes the query; it never writes those tables.

A rule on a field better-auth receives is enforced in that plugin's `before*` hook with the `@repo/protocol` schema the website's form builds on. `auth/organization-rules.ts` does this for an organization's name and slug.

### Where boundary schemas live

A schema that crosses the wire, such as a router's input, lives in `@repo/protocol` and the router imports it; `packages/protocol/AGENTS.md` holds its rules. Any other Zod schema is co-located with its consumer.

### Boundaries are schemas; types are derived

Drizzle tables under `src/db/schema/` are the source of truth for storage. Derive rows with `$inferSelect`; use enum columns, checks, compound constraints, and typed JSON columns to make invalid storage states impossible.

A closed set that crosses the wire, such as an invoice's statuses, is declared in `@repo/protocol`, and its column is built from that tuple. A set only storage uses keeps its tuple and derived union in its schema module.

## Principals and procedures

- User: `authProcedure` guarantees an authenticated `Session`; `orgProcedure` additionally guarantees `OrgSession` with an active organization.
- Superadmin: `superadminProcedure` guarantees the application-level `superadmin` role without requiring an active organization.

Choose the narrowest procedure that guarantees a resolver's context. Build new procedures with `buildXProcedures(baseProcedure, deps)` and wire them in `buildApp`.

## Dependency injection

`buildApp` constructs the graph once: repositories take the database, services take repositories, and routers take services and procedures. It returns routers, the context factory, and typed caller factories for tests and scripts.

Environment is read only in `apps/api/src/env.ts`; the parsed values enter `buildDb`, `buildAuth`, and `buildApp`. The backend stays Hono-free. `apps/api/src/server.ts` owns HTTP and constructs the adapters.

`EmailSender` is the outbound email port. `buildAuth` receives it for invitations and password resets. The API uses `LoggingEmailSender`; a project may replace that adapter without changing the backend.

## Errors

Every backend error extends an abstract intermediate in `errors/base.ts` that fixes its `trpcCode`, such as `NotFoundError`; `trpcCode` is declared nowhere else. Add every new `errorCode` to the `BackendErrorCode` union. Invariant checks throw an `InternalServerError` subclass with an `<AREA>_INVARIANT_VIOLATION` code, and upstream failures extend `BadGatewayError`.

A refusal thrown inside a better-auth hook extends better-auth's `APIError`, the only error its HTTP handler maps to a status.

A repository write whose named Postgres constraint should surface as a domain error wraps only that statement with `withConstraintErrors(write, mapping)` from `db/constraint-errors.ts`. Export each mapped constraint name as a `const` from its schema module and use it both in the Drizzle declaration and as the mapping key. The helper rethrows the mapped domain error with the driver error as its cause; it never returns a violation from inside a transaction. Constraints that represent internal invariants remain unmapped and surface as 500s.

## Logging and telemetry

Import the global logger and create a named child at module or class scope. The tRPC middleware opens a span per procedure and scopes `trpcPath` and `trpcType` tags.

## Module resolution

This is a Node-ESM package, so relative imports include the explicit `.ts` extension (`from "../errors/base.ts"`) — the opposite of the Vite website. This package is consumed through the `@repo/source` condition. Load the `packages` skill before changing manifests, configs, exports, or build behavior.

## Testing

Integration tests use real Postgres. Global setup resolves `TEST_PG_ADMIN_URL` when present or starts a testcontainer, migrates one template per run, and clones a database per suite. `TestHarness` constructs the production graph through `buildApp`, seeds a user and organization, and exposes typed callers. Substitute only the `EmailSender`; do not mock internal collaborators or export internals for tests.

## Migrations

`pnpm db:generate --name <name>` writes the next migration under `drizzle/` from the schema diff. It never connects, so any `DATABASE_URL` will do when `.env` lacks one; add `--custom` for an empty file to hold a data-only change.

Deployed tables hold rows, and the test template migrates an empty database, so a failing `ADD COLUMN … NOT NULL` only shows up on deploy. Add a required column as nullable, backfill it, then set `NOT NULL`, all in one migration.

## References

- Load the `packages` skill before editing manifests, TypeScript/Vite/Vitest configuration, Dockerfiles, or telemetry app entrypoints, and when diagnosing workspace resolution or missing automatic spans.
- The root `AGENTS.md` holds the cross-cutting type-safety, dependency-injection, testing, logging, and comment principles implemented here.
