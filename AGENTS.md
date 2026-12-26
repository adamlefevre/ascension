<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

## Ascension

Personal auto-scheduling planner (Next.js + Drizzle + Postgres/PGlite). `README.md` has the feature list, env setup and module map; don't duplicate it here.

### Verify your change

Run these before calling work done: `npm run lint`, `npm run typecheck`, `npm test`. Run `npm run e2e` only for UI or routing changes (it builds the app; slow). `npm install` first if `node_modules/` is missing (the Next.js docs mentioned above live there).

No env vars are needed locally: with no `DATABASE_URL` the app uses embedded PGlite in `.data/`. Never point scripts at a real `DATABASE_URL` unless asked.

### Invariants (easy to break, not obvious from the code layout)

- **All mutations go through `src/lib/services.ts`.** Both the UI (`src/lib/actions.ts`) and the AI assistant (`src/lib/ai/tools.ts`) call it. Add new operations there, then expose them in both. `services.ts` does no auth checks; `actions.ts` does (`requireOwner`).
- **Every mutation that can change the plan ends with `reschedule()`.** Forgetting it leaves the calendar stale.
- **`src/lib/scheduler/` stays pure.** No DB, network or `Date.now()`; inputs in, plan out. Keep it unit-testable.
- **Time zones:** use the helpers in `src/lib/time.ts` (`@date-fns/tz`, DST-safe) for local-day math. Don't use `setHours`/`getDay` on `Date` for user-local logic.
- **Schema changes:** edit `src/db/schema.ts`, run `npm run db:generate`, commit the new `drizzle/` files. Never hand-edit existing migrations or `drizzle/meta/`.
- **Calendar providers:** code against the interface in `src/lib/calendar/provider.ts`; `fake-google.ts` is the test double. Tests must not hit Google or Anthropic.
- **Assistant safety:** destructive assistant tools must stay behind the confirm flow (`resolvePendingAction` in `src/lib/ai/tools.ts`).

### Roadmap

Read `roadmap.md` before starting work. In the pull request that finishes a task, move it to Done with the date and PR link. Don't set epics, sprint dates or priorities yourself; write a `**Question:**` for the owner.

### Conventions

- Path alias `@/` maps to `src/`.
- Tests are colocated as `*.test.ts` (vitest, `src/**` only); browser tests live in `e2e/`.
- Validate external input with zod (`services.ts` schemas are the model to follow).
