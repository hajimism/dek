# apps/pub

The dek.pub server: a Void app (Svelte 5, on Cloudflare Workers) and, in `serve/`, the Worker that serves built decks. It is AGPL-3.0 (`LICENSE`), unlike the rest of the repository. Read the root `AGENTS.md` first; this file adds to it.

## Layout

- `pages/`: server-rendered pages, `.server.ts` beside each for its loader.
- `routes/api/`: the JSON API `dekc pub` and the pages call. Its shapes are `../../src/pub/protocol.ts`, shared with the CLI.
- `src/model/<name>/`: one folder for each thing a person deals with on dek.pub: `person`, `deck` (with `grant/`, `version/`, `serving/`, `like/` and `public-comment/` inside), `comment` (review threads). A model holds its types in `type.ts`, its rules in plain files, its storage in `*.server.ts` files, and the components that show it in `ui/`.
- `src/model/<name>/feature/<task>/`: a task a page or a route carries out that takes more than one store function, with its own loader and components, and its `type.ts` when it has types of its own: `deck/feature/publish`, `talk`, `manage` and `sitemap`; `person/feature/choose-handle`, `connect-cli`, `profile`, `settings` and `sign-in`.
- `src/shell/`: what every page shares: the data the middleware hands each page, the header and the footer.
- `src/common/`: what knows no model: the HTTP helpers, IDs, words in each language, and generic components with the design tokens. `src/common/void-auth.server.ts` is the only file that reaches into Void's internals.
- `tests/unit/`: one file for each model and for `common` and `shell`, plus `boundaries.test.ts` and `secrets.test.ts`, for `scripts/app-secrets.ts`; `tests/medium/`: the stores against D1 and R2 in workerd, one file for each model; `tests/browser/`: components and the browser-side classes.
- `db/schema.ts`: dek.pub's tables. After a change, run `bun run db:generate` and commit the SQL in `db/migrations/`. A migration is only ever added: production holds rows, and one edited after it ran leaves the database apart from the schema. Every enum or boolean column gets its CHECK, through `oneOf` or `flag`, when the column is made, since adding one later rebuilds the table. Read every generated migration: one that rebuilds `user` deletes every session and account through Better Auth's cascading keys.
- `serve/`: the serve Worker, a plain Worker deployed with wrangler.
- `infra/`: `alchemy.run.ts`, the zones, zone settings and DNS records no deploy command writes, applied with Alchemy. It never declares what `void deploy` or `wrangler deploy` writes, and nothing else imports from it. Every host it declares serves HTTPS: both origins send HSTS with `includeSubDomains`, so a host without HTTPS cannot be reached.

## Rules

- **Nothing in `../../src/` imports from here.** The dependency goes one way.
- **The deck is never on the app's origin.** It is served from `d-<id>.dekusercontent.com` (in development `d-<id>.localhost:5173`) inside a sandboxed iframe; the page talks to it only through the embed API (`docs/reference/embed.md`).
- **A deck someone may not see is a 404, the same as one that does not exist.**
- **A route keyed by a deck's ID reads the deck through `requestedDeck`, `ownedDeck` or `deletableDeck`** (`src/model/deck/store.server.ts`), never `deckById` and a check of its own. The ID is no secret, since `script.md` commits it, and only `requestedDeck` carries the request's `?key=`.
- **Log a request by its path, never its query:** a `link` talk's key rides in `?key=`.
- **What only the person themself may do goes through `requireSessionPerson`**, or `sessionOperator`, which answers 404, so an API key cannot: listing or revoking one key, changing a name or links, an operator's invitations. A key may publish, comment, share, and revoke every key of its account.
- **A row under a deck or a thread is inserted by `INSERT … SELECT` from its parent row** (`rowFields`). dek.pub's own tables have no foreign keys: the guarded insert checks that the parent still exists, and the deletion batch removes existing children. Better Auth's tables have their own constraints.
- **A list is whole, or says there is more.** `dekc pub comments reply [deck] <id> <text>` also accepts a shared thread number (`3`) or a team thread number (`T2`). It matches the scope and number across all statuses.
- **Never render a deck's text as HTML.** The script article prints paragraphs as text.
- **A change to the HTTP API changes `src/pub/protocol.ts` and both sides in one pull request.**
- **In `src/` and `pages/`, only a `*.server.ts` file calls Void or imports another `*.server.ts`.** The order is common, person, shell, deck, comment: each imports only those before it, and a later model only from a feature. A model's own files import no feature, and a feature no other feature. `tests/unit/boundaries.test.ts` says what may import what, and fails on an import that breaks it.
- **A model's or feature's types go in its `type.ts`;** a type only one file's functions take may stay beside them. Read what comes from outside the code (Better Auth, a JSON column, R2, a cookie) through a zod schema there; take row types from `@schema` with `import type`, and wire shapes from the protocol. Nothing a component imports may import zod; the boundaries test follows the imports to check.
- **Every change an owner makes to a deck goes through `updateDeck`** in `src/model/deck/store.server.ts`, and every version through `recordVersion`; both write the access file the serve Worker reads (`syncAccess`). `updateDeck` narrows the file before the row and opens it only after. D1 and R2 do not commit together; [SECURITY.md](../../SECURITY.md#dekpub) records the limit under concurrent writes. A deck is deleted only through `deleteDeck`, which takes the access file away first; a table that holds rows of a deck is listed in `DECK_ROWS` (`src/model/deck/deletion.ts`).
- **A decision goes in a pure function, and a store only reads, writes and calls it.** Put the function in a plain file of the model whose rule it is, and only what knows no model in `src/common/`. What models share goes in the earliest model that holds it, such as `Caller` in `person/type.ts`; there is no shared model layer. Test it in `tests/unit/`; test a store's queries and the order of its writes in `tests/medium/`; keep `tests/e2e/` for a journey through the CLI and the pages.
- **A page calls the API through `paths`** in `../../src/pub/paths.ts`, which brings no zod, **and reads each answer through `called` or `showFirst`** in `src/common/ui/call.ts`, with the table of the codes the server answers each problem with.
- **File names are kebab-case**, Svelte components included, except the names Void reads in `pages/` and `middleware/`.

## Run it

```bash
bun run setup        # .env from dev.env, Void's types
bun run dev          # http://localhost:5173, decks on d-<id>.localhost:5173; refuses to start if 5173 is taken
bun run check        # svelte-check with TypeScript 6
bun run check:serve  # the serve Worker's own tsconfig
bun run test         # unit tests in Node, the stores against D1 and R2 in workerd, components in Chromium
bun run test:serve   # the serve Worker, in workerd
bun run test:e2e     # the whole round trip, dekc against vp dev
```

`.env` names port 5173 in `APP_ORIGIN` and `DECK_ORIGIN`, so the dev server never moves to another port: decks would load from whatever holds 5173. To run on another port, change both.

Email/password login works only where `.env` has `DEK_PUB_DEV_LOGIN=1`, as `dev.env` does. GitHub sign-in needs a real OAuth app's ID and secret in `.env`.

An operator manages `sign_up_invites` on `/settings`. A verified address may sign up if it matches an operator, an unclaimed invite or a waiting deck grant. An unclaimed `@<GitHub login>` invite matches GitHub's profile without requiring a verified email. Matching invites are claimed best effort after account creation. `DEK_PUB_OPEN_SIGN_UP=1` lets anyone sign up, and counts only where `DEK_PUB_DEV_LOGIN` is 1 too; `dev.env` sets both, and production keeps both unset. A `.env` written before it has neither the switch nor any entry, which lets only the operators and the people decks are shared with sign up, so replace its `DEK_PUB_INVITED=*` with `DEK_PUB_OPEN_SIGN_UP=1`. The email form verifies no address, so it makes an account only where sign-up is open. `tests/e2e/server.ts` keeps sign-up closed, and the run's operator invites the addresses it signs up.

`DEK_PUB_OPERATORS` names, by email address, the people who run dek.pub: the account whose verified address is listed may delete anyone's talk with `dekc pub takedown`, and each such deletion is logged, and may invite people on `/settings`. A verified listed address may make an account even on an empty database; the password form never makes an operator. The list is empty in `dev.env`; `tests/e2e/server.ts` names the run's operator by address.

Production's values are in `fnox.toml`, encrypted with age, in the profile `prod`; the default profile holds nothing, since local runs take `.env`. `fnox -P prod set NAME --provider age` stores a value, `fnox -P prod check` says which are missing, and `bun run secrets` puts them on the app's Worker with `void secret put` and `SERVE_TOKEN_SECRET` on the serve Worker with `fnox push`. Reading a value needs an age private key whose public key `fnox.toml` lists. Never store `DEK_PUB_DEV_LOGIN`, `DEK_PUB_OPEN_SIGN_UP` or `BETTER_AUTH_SECRET` there; the script refuses them.

Mail is kept, not sent, by the dev server: its inbox is at the URL `vp dev` prints on start, `/__void/inbox` with the token in `.void/dev-trigger-token`. `tests/e2e/server.ts` reads it the same way.
