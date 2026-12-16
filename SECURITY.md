# Security policy

## Supported versions

dek is 0.x. Only the latest release on npm, [`@hajimism/dek`](https://www.npmjs.com/package/@hajimism/dek), receives fixes.

## Reporting a vulnerability

Report it privately through GitHub: [open a draft security advisory](https://github.com/hajimism/dek/security/advisories/new). Please do not open a public issue.

Include the dek version (`dekc --version`), the Bun version, and the steps that reproduce it. You can expect a first reply within a week. Once a fix is released, the advisory is published with credit to you unless you ask otherwise.

## Scope

dek reads and writes files inside a project, serves decks over HTTP on your machine or LAN (`dekc --remote`), and fetches other decks from GitHub (`dekc ref`). Reports about any of these are in scope: reading or writing outside the project, reaching the dev server or presenter notes without the password, code running from a fetched deck, or a fetched deck's text passing as dek's own: in a hint, in `AGENTS.md`, or as what a terminal shows.

A project's own files are in scope too, when `dekc` is started as its bin (`dekc`, `bunx dekc`, or the `node_modules/.bin/dekc` that installing dek wrote): a `.env`, `bunfig.toml`, `tsconfig.json`, or any other file in a project choosing a program dek runs, running code in dek's process, or choosing where a token goes. The launches and the files this leaves out are listed under [Out of scope](#out-of-scope).

dek.pub is in scope too, with the serve Worker that answers on `dekusercontent.com`: reading or changing a deck, a version, a comment, a grant or an account you were not given; a deck's code reaching the app's origin, its cookies, or another deck; a key or sign-in link granting access beyond what it was issued for; and a way to make dek.pub send mail or store data far past what one account is meant to. dek.pub's `/.well-known/security.txt` points here. Out of scope are reports that only a scanner made, with no way to use them, and testing that sends dek.pub enough traffic to slow it for others.

## What dek guarantees

dek trusts the user who runs `dekc` and the environment they start it in: the arguments, `PATH`, the `DEK_` variables, and `GITHUB_TOKEN` or `GH_TOKEN`. Everyone else is trusted with what follows, and no more. Each guarantee names the module that keeps it and the tests that show it. A change that weakens one changes this section in the same pull request; a new route, a new command that reads a ref, or a new place a slide script runs adds its line here.

### The deck author

Whoever wrote the project's decks, which may be the author of a repository you cloned. They control `script.md`, `theme.css`, `slides/`, `assets/`, `voice.toml`, and `dek.toml`, and so the pages built from them.

| Guarantee | Enforced in | Shown by |
|---|---|---|
| Building a slide compiles its script for the page without running its top level in the compiler process. Imports are refused before Bun's transpiler reads them. | `src/core/slide-script.ts` | `tests/core/slide-script.test.ts` |
| Lint and the dev server do evaluate a script's top level to read `motion`. They use a separate Bun process with an empty environment, a timeout and a `node:vm` context. This limits the effect of a broken script; it is not a security sandbox. | `src/core/slide-script-eval.ts`, `src/core/slide-eval-worker.ts` | `tests/core/slide-script.test.ts` |
| A page dek draws itself (`shot`, `check`, `lint --visual`, `pdf`, `pptx`, `video`, `--visual`, and `build`'s cover picture) is drawn in Chromium with the network off and its sandbox asked for first. Where the sandbox cannot start, the project's own decks are drawn again without it, with a warning on stderr once per run and `unsandboxed` in `--json`. `DEK_ALLOW_UNSANDBOXED=1` quiets the warning but leaves the field. | `src/core/playwright.ts`, `src/core/playwright-visual.ts`, `src/core/sandbox.ts`, `src/video/worker.ts` | `tests/core/playwright.test.ts`, `tests/core/playwright-browser.test.ts`, `tests/core/sandbox.test.ts`, `tests/cli/shot.test.ts` |
| Project source links checked by `safe-fs` must resolve inside the project, outside hidden paths, with the same extension. `decks/` must resolve to a non-hidden directory inside the project. A local asset reference must resolve to a regular file inside the deck; it need not keep its extension or avoid hidden paths. | `src/core/safe-fs.ts`, `src/core/resolve.ts`, `src/core/assets.ts` | `tests/core/safe-fs.test.ts`, `tests/core/config.test.ts`, `tests/core/resolve.test.ts`, `tests/server/dev.test.ts` |
| `safe-fs` replaces files by renaming a fresh file into place. Videos and ref snapshots are staged before installation. `init` and `new` create starter files exclusively, without overwriting existing files. Lint restricts raw writes, process launches and archive APIs to their designated uses. | `src/core/safe-fs.ts`, `src/cli/files.ts`, `src/video/mux.ts`, `src/core/ref.ts`, `biome.json` | `tests/core/safe-fs.test.ts`, `tests/core/raw-apis.test.ts` |
| The voice engine `voice.toml` names receives the script's text. A redirect from it is not followed. | `src/voice/engine.ts` | `tests/voice/engine.test.ts` |

### A ref's or a pack's author

Someone else, whose deck you pinned in `[refs]` to read as a model. They control every file and name in their repository or pack. They do not control the pin, which files a snapshot keeps, or where it is written.

| Guarantee | Enforced in | Shown by |
|---|---|---|
| A GitHub tarball is at most 200 MB, downloaded within 10 minutes, and unpacked to at most 1 GB and 200,000 entries. A pack is at most 50 MB, unpacked to at most 100 MB and 10,000 entries. A snapshot keeps at most 50 MB. | `src/core/github.ts`, `src/core/ref.ts` | `tests/core/ref.test.ts`, `tests/core/pack.test.ts` |
| dek reads a tar with its own reader, which never unpacks more than it counted. Each file is a copy of the bytes the tar stores for it. Folders and links are skipped. A sparse file, a device, any other entry type, a malformed header, a name over 4096 bytes, or data after the end is refused before any file is made. | `src/core/tar.ts` | `tests/core/tar.test.ts` |
| After the tar's top folder is dropped, an entry that is absolute, holds a backslash, or has an empty, `.`, or `..` segment is left out. | `src/core/ref.ts` | `tests/core/ref.test.ts` |
| A snapshot keeps only `dek.toml`, `script.md`, `theme.css`, `slides/`, `assets/`, and a license. It is written beside the old one and swapped in, never through a link under `refs/`. A pack's copy in `packs/` is written and removed only as a plain file. A GitHub ref pins a commit. When restoring a pack, dek reads it within the limits above and hashes the kept files; a mismatch refuses installation of the snapshot. | `src/core/ref.ts`, `src/cli/ref.ts` | `tests/core/ref.test.ts`, `tests/cli/pack.test.ts` |
| Only `ls`, `show`, `theme`, and `shot` take a ref as their deck. `new --theme-from` can copy its theme with a first line that names the ref. Commands that need a writable project, including `init` and the dev server, refuse to operate inside a ref; project-independent commands such as `help` do not need to resolve one. A ref is never linted, built, or served, and its shots go to the reading project's `.cache/refs/`. | `src/cli/scope.ts`, `src/core/ref.ts`, `src/server/dev.ts`, `src/core/shot-cache.ts` | `tests/cli/ref-read.test.ts`, `tests/server/dev.test.ts` |
| A ref's slide scripts run only in `dekc shot`, in Chromium with the network off, and only inside the sandbox unless you set `DEK_ALLOW_UNSANDBOXED=1`. dek reads that variable in its own process, never in a worker. | `src/core/sandbox.ts`, `src/core/playwright.ts` | `tests/cli/shot.test.ts`, `tests/core/playwright.test.ts` |
| For a ref, `ls`, `show` and `theme` JSON can retain raw text and name the source in `ref`; `shot` returns shot paths without a `ref` field. All four list affected lines in `hidden` when the source they scan contains hidden characters. Text output warns on stderr and shows those characters as `⟨U+XXXX⟩` in displayed source. | `src/core/foreign-text.ts`, `src/cli/scope.ts`, `src/cli/text.ts`, `src/cli/shot.ts` | `tests/core/foreign-text.test.ts`, `tests/cli/ref-read.test.ts`, `tests/cli/new.test.ts` |
| Hints about a ref use dek's wording; suggested ref commands can take the ref name or a ref-authored slide slug. Lists of foreign names go in the message (at most ten, 40 characters each); quoted parse or compile errors take one line of at most 200 characters. `dekc pub` errors, by contrast, can carry a server-supplied hint. | `src/core/foreign-text.ts`, `src/core/ref.ts`, `src/cli/address.ts`, `src/cli/shot.ts`, `src/core/pub/client.ts` | `tests/core/ref.test.ts`, `tests/cli/ref-read.test.ts`, `tests/core/pub.test.ts` |
| A ref's deck title is one line of at most 80 characters in generated `AGENTS.md` and the text output of `dekc ref` and `dekc ls`. Their JSON can retain the original title. | `src/core/sync.ts`, `src/core/foreign-text.ts`, `src/cli/text.ts` | `tests/cli/ref.test.ts` |
| No escape dek did not write reaches a terminal. Every control character except a line break and a tab shows as U+FFFD, color codes included, and only the seven color codes dek paints with get through. | `src/cli/tty.ts`, `src/cli/format.ts`, `src/cli/result.ts` | `tests/cli/tty.test.ts`, `tests/cli/format.test.ts` |
| `dekc show` of a ref opens with a line that says it is someone else's deck. Only dek starts a `--- <file>` part: a file's line that would look like one is shown one space further in. | `src/cli/text.ts`, `src/cli/result.ts` | `tests/cli/result.test.ts`, `tests/cli/ref-read.test.ts` |
| `dekc ref`, `pack`, `new`, and `init --deck` refuse names with control or hidden characters. Discovery does not apply the new-name check to existing deck directories. | `src/core/ref-name.ts`, `src/core/path.ts`, `src/core/resolve.ts` | `tests/cli/new.test.ts`, `tests/cli/init.test.ts` |

### The audience of `dekc --remote`

Anyone who can reach your machine over the network. They control the requests they send, and a phone that scans a pairing code.

| Guarantee | Enforced in | Shown by |
|---|---|---|
| The server listens on `127.0.0.1`. It listens on `0.0.0.0` only with `--remote`. | `src/server/dev.ts` | `tests/server/dev.test.ts` |
| With `--remote`, dek makes a new 10-letter password (50 bits) on each start, and you cannot choose it. A request is the presenter's when it carries that password by HTTP Basic or `?token=`, or carries a pairing cookie. dek compares each in constant time. | `src/server/lan.ts`, `src/server/auth.ts` | `tests/server/auth.test.ts`, `tests/server/dev.test.ts` |
| A pairing code is 16 characters (80 bits) and works once within 5 minutes. The redirect removes the code from the address and sets an HttpOnly, SameSite=Lax cookie with a 12-hour browser max-age. The server accepts its secret until restart. | `src/server/pairing.ts`, `src/server/auth.ts` | `tests/server/pairing.test.ts`, `tests/server/dev.test.ts` |
| The audience gets the deck list, the player without notes, the slides, the theme, the deck's `assets/`, the sync and reload events, and a socket that hears the deck's position and the laser and drops whatever the audience sends on it. Everything made from the script belongs to the presenter: the presenter view and notes, the voice timeline and audio, `goto` and `current`, marks, annotations, and diagnostics. A route cannot compile without a place in `ROUTE_EXPOSURE`. | `src/server/auth.ts`, `src/server/routes.ts`, `src/server/deck-assets.ts`, `src/server/pages.ts` | `tests/server/auth.test.ts`, `tests/server/dev.test.ts` |
| A server started for one deck serves no other deck, and a deck has one server at a time. | `src/server/routes.ts`, `src/server/lock.ts` | `tests/server/routes.test.ts`, `tests/server/lock.test.ts` |
| dek prints the password for the presenter. On disk it keeps it in the server lock (`.dek/server.json` or `.dek/servers/<deck>.json`, mode 0600). `.dek/servers/` ignores itself in git. The `url` that `dekc goto` and `dekc current` print never holds the password. | `src/server/lan.ts`, `src/server/lock.ts`, `src/cli/goto.ts` | `tests/server/lock.test.ts` |

### Other websites open in your browser

They can make the browser send a request to any address and port, and frame or embed what comes back.

| Guarantee | Enforced in | Shown by |
|---|---|---|
| The dev server answers only to a loopback Host (`127.0.0.1`, `localhost`, `[::1]`). With `--remote` it also answers to an IP address or this machine's name, but never to another DNS name. This stops DNS rebinding. | `src/server/auth.ts` | `tests/server/auth.test.ts` |
| A request that is not a GET, and any WebSocket, must carry the server's own Origin or none. `null` is refused. | `src/server/auth.ts` | `tests/server/auth.test.ts` |
| Every answer dek writes, refusals and errors included, carries `X-Content-Type-Options: nosniff`, `Cross-Origin-Resource-Policy: same-origin`, and `Content-Security-Policy: frame-ancestors 'self'`. Another site, including another port of `localhost`, cannot play the voice, read the theme, tell decks apart, or frame a page, even in a browser that has the `--remote` password. | `src/server/auth.ts`, `src/server/dev.ts` | `tests/server/auth.test.ts`, `tests/server/dev.test.ts`, `tests/server/dev-browser.test.ts` |

### The project's directory, as configuration of the Bun that runs dek

This holds when `dekc` is started as its bin. The directory holds `.env` files, `bunfig.toml`, `tsconfig.json`, `package.json`, `node_modules`, and links.

| Guarantee | Enforced in | Shown by |
|---|---|---|
| The bin runs Bun with `--no-env-file --config=/dev/null`; dek's Bun workers also get `--no-install`. On launches without `--no-env-file`, dek drops `DEK_` variables and `NODE_TLS_REJECT_UNAUTHORIZED` named in the working directory's standard `.env` files and warns if it dropped any. | `src/cli.ts`, `src/cli/env-file.ts`, `src/core/spawn.ts` | `tests/cli/env-file.test.ts`, `tests/core/spawn.test.ts` |
| The package ships its own `tsconfig.json`, so a project's `paths` cannot redirect dek's imports. | `package.json`, `scripts/check-package.sh` | `scripts/check-package.sh` |
| dek finds Playwright in its own install, and rumdl on `PATH` or beside its install, unless a `DEK_` variable names them. It never looks in the project's `node_modules`. | `src/core/playwright.ts`, `src/core/rumdl.ts` | `tests/core/playwright.test.ts`, `tests/core/rumdl.test.ts` |
| dek sends a GitHub token only when you set it in `GITHUB_TOKEN` or `GH_TOKEN`, and only to `https://api.github.com`. It never asks `gh` for one. | `src/core/github.ts` | `tests/core/github.test.ts` |
| `dekc init` uses `bun add --ignore-scripts` for packages and `bun x` for the optional Chromium install. Neither is launched with the worker flags. | `src/cli/init.ts` | `tests/cli/init.test.ts` |

### Plugins

A plugin is a program you installed, `dek-<name>`. It runs with your privileges.

| Guarantee | Enforced in | Shown by |
|---|---|---|
| A project names the plugins it uses and nothing more. It never names a path, an argument, or a program. | `src/core/config.ts` | `tests/core/config.test.ts`, `tests/cli/plugin.test.ts` |
| dek finds `dek-<name>` only on `PATH`, skipping every entry that is relative or whose real path is inside the project, and starts it by its absolute path. On Windows it takes only an `.exe`. dek runs its official plugins from its own files, never from `PATH`. | `src/core/plugin-host.ts` | `tests/core/plugin-host.test.ts` |
| `dekc sync` runs `manifest` to pin the plugin's promise in `plugins/<name>/plugin.json`. For a pinned check, `lint` and `check` run `manifest` before comparing it with the pin; a mismatch skips `check` until accepted with `dekc sync --accept <name>`. `pub publish` calls lint. The dev server and `build` do not start plugins. | `src/core/plugin-host.ts`, `src/cli/pub.ts` | `tests/core/plugin-host.test.ts`, `tests/cli/sync.test.ts` |
| `manifest` gets 10 seconds and `check` gets 30. Each finding's message and hint are one line of at most 300 characters. A location outside the deck and the plugin's `plugins/<name>/` is omitted, not the finding. An undeclared rule is reported as `DEK046`. | `src/core/plugin-host.ts` | `tests/core/plugin-host.test.ts` |
| No third-party plugin's script reaches a deck. `sync` reports a third-party `page` as `unsupported` and does not pin it. With no lock, generated `AGENTS.md` lists the plugin as “not pinned yet.” | `src/core/plugin-host.ts`, `src/core/plugin.ts` | `tests/core/plugin-host.test.ts`, `tests/core/plugin.test.ts` |

### A page that frames a built deck

| Guarantee | Enforced in | Shown by |
|---|---|---|
| The deck posts only `dek:` messages to its parent, and none carries the script, the notes, or anything else of the presenter view, even from a build without `--public`. | `src/core/embed-protocol.ts`, `src/runtime/embed.ts` | `tests/core/embed-protocol.test.ts`, `tests/runtime/embed-player.test.ts` |
| The deck acts on a message only from its own parent window, and only one with exactly the fields its type names, within bounds: strings of 1 to 256 characters and at most 1000 marks. | `src/runtime/embed.ts`, `src/core/embed-protocol.ts` | `tests/core/embed-protocol.test.ts` |

### Dependencies and releases

| Guarantee | Enforced in | Shown by |
|---|---|---|
| No job that runs dependency code can mint the token npm publishes with. `pack` installs, checks, and uploads the tarball, and has no `id-token`. `publish` holds `id-token: write`, installs nothing, and publishes that tarball with `--ignore-scripts`. Only `deploy` may write to Pages. | `.github/workflows/release.yml`, `.github/workflows/pages.yml` | each release's `pack` job |
| Actions are pinned to commits. No checkout keeps its token. Downloaded tools are checked against their SHA-256. | `.github/workflows/` | the Scorecard workflow |
| `bun install` here takes no version published in the last seven days, and Dependabot waits as long, except for security updates. | `bunfig.toml`, `.github/dependabot.yml` | |

### dek.pub

dek.pub is the server in `apps/pub/`, and `dekc pub` is its client. Against it stand: anyone on the web, including the code in a deck someone else published; a signed-in account the deck is not shared with; the guests a deck is shared with, against its team; and whoever holds a leaked link, key, or token. In this table, paths under `apps/pub/` drop that prefix, and paths starting `src/` or `tests/` of dek itself are marked "dek's".

| Guarantee | Enforced in | Shown by |
|---|---|---|
| A deck runs only on its own origin, `d-<id>.dekusercontent.com`. A separate Worker serves it and reads no database and no cookie, so a deck's code never runs beside dek.pub's session or another deck. | `serve/src/index.ts`, `src/model/deck/serving/origin.ts`, `serve/wrangler.jsonc` | `serve/test/serve.test.ts` |
| A served deck cannot fetch remote subresources, open network connections through `connect-src`, or submit forms. Its CSP permits inline scripts and styles and local data/blob media; the sandbox permits popups, so this is not a ban on navigation. Only dek.pub may frame it unless this is an open, embeddable build. Deck HTML is sent with `no-referrer`. | `serve/src/index.ts` (`deckHeaders`), `src/model/deck/serving/access-file.ts` | `serve/test/serve.test.ts` |
| Without a token, the serve Worker hands out only the current version of a `public` deck, without the script unless the script is public. Anything else needs a token the app signs (HMAC-SHA-256) after its own access check, for one deck, version, and build, and good for 10 minutes. The Worker answers only GET and HEAD, and a deck with no readable access file gets nothing. | `serve/src/index.ts`, `src/model/deck/serving/access-file.ts`, `src/model/deck/serving/serve-token.ts`, `src/model/deck/feature/talk/frame.server.ts` | `serve/test/serve.test.ts`, `tests/unit/deck.test.ts` |
| Before restricting visibility, script access or embedding, dek.pub narrows the access file, then updates the database row and syncs the file from that row. Deletion removes the file first and attempts to restore it if the database deletion fails. Only an open build is cacheable, for 60 seconds. These writes are not a transaction across D1 and R2; see the limitation below. | `src/model/deck/store.server.ts`, `src/model/deck/sync-access.server.ts`, `src/model/deck/deletion.ts` | `tests/unit/deck.test.ts`, `tests/medium/deck.test.ts` |
| From narrowest to widest, a `team` deck opens to its owner and the team's grants, a `private` one to any grant, a `link` one to any grant or its key, and a `public` one to anyone. Anyone it does not open to gets the same 404 as for a deck that does not exist, and so does anyone asking for a thread, version, picture, or key they may not see. The deck ID alone opens nothing. | `src/model/deck/access.ts`, `src/model/deck/store.server.ts` | `tests/unit/comment.test.ts`, `tests/unit/deck.test.ts`, `tests/medium/deck.test.ts` |
| A `link` deck's key is 26 characters (about 134 bits), compared in constant time, and replaced only by a new link. It opens no other visibility. Grant invitations, review mail, `dekc pub comments`, the canonical URL and `og:url` omit the key. When an owner or grantee opens the talk, its page puts the reusable key in the address bar. | `src/common/ids.ts`, `src/model/deck/deck.ts`, `src/model/deck/feature/talk/ui/talk-page.svelte` | `tests/unit/deck.test.ts`, `tests/medium/deck.test.ts`, `tests/e2e/run.ts` |
| Guests read only shared review threads, and a team thread is a 404 to them. A thread once shared is never narrowed. Mute and notices follow the same rule. Only the owner and `comment` grants write review threads. Only a signed-in account writes a public comment, and only on a `link` or `public` deck that allows them. | `src/model/comment/access.ts`, `src/model/deck/access.ts`, `src/model/deck/public-comment/access.ts` | `tests/unit/comment.test.ts`, `tests/medium/comment.test.ts` |
| Only the owner manages or deletes a deck, and an operator may delete one. An operator is named by a verified address in `DEK_PUB_OPERATORS`, never by a handle or a login, and may do nothing else to another's talk. | `src/model/deck/access.ts`, `src/model/person/operator.ts` | `tests/unit/deck.test.ts`, `tests/unit/person.test.ts` |
| Production admits a verified address listed in `DEK_PUB_OPERATORS`, an unclaimed sign-up invite or a waiting deck grant. An unclaimed invite for a GitHub login instead matches GitHub's profile without a verified email; the stored login cannot change. Invite claims are best effort after account creation. A grant by address is claimed only by an account that verified it, at sign-in or when the grant is made. Only an operator in a browser sees the sign-up invites. | `auth.ts`, `src/model/person/invited.ts`, `src/model/person/sign-up-invite.ts`, `src/model/person/feature/settings/invites.server.ts` | `tests/unit/person.test.ts`, `tests/medium/person.test.ts` |
| Better Auth exposes sign-in and its callbacks, sign-out, session lookup, its error page and the device flow. Email/password sign-in and sign-up require dev login. A test fails if an upgrade exposes another endpoint. After sign-in, the redirect goes only to dek.pub's own paths. | `auth.ts`, `src/model/person/sign-in-path.ts` | `tests/unit/person.test.ts` |
| A sign-in link is mailed only to an address that has an account or may make one, and the answer is the same either way. A link works once, for 15 minutes, and its token is stored hashed. GitHub's tokens are stored encrypted. | `auth.ts`, `src/model/person/feature/sign-in/link.server.ts` | |
| The device flow takes only the client `dekc`, for 15 minutes. A CLI key lasts a year, is named after the machine's first host label, and is listed by ID, name, and dates, never by its value. A key cannot list keys, revoke another key alone, or change settings. It can revoke itself, or every key of its account. | `auth.ts`, `src/model/person/api-key.server.ts`, `src/model/person/actor.server.ts` | `tests/unit/person.test.ts`, `tests/e2e/run.ts` |
| Routes using the `api` wrapper reject unsupported `dek-protocol` headers before the handler runs. Except for GET, HEAD and OPTIONS, a request with a cookie must carry the request URL's own origin. | `src/common/http.ts`, `src/common/http.server.ts` | `tests/unit/common.test.ts` |
| An owner's grants mail at most 20 invitations in any 24 hours, over all their decks, counted in one statement so that requests at once cannot pass it. Deleting a deck does not reset the count. | `src/model/deck/grant/grant.ts`, `src/model/deck/grant/store.server.ts` | `tests/unit/deck.test.ts` |
| A JSON body is at most 1 MiB. A version must state its length, and holds at most 50 MiB of files and a 4 MiB manifest. A title is at most 500 characters, a description or message 2000, and a profile at most 5 `https` links. `dekc pub publish` checks the bounds before it sends. | `src/common/http.server.ts`, `src/model/deck/feature/publish/publish.server.ts`, `src/model/person/link.ts`, dek's `src/pub/protocol.ts` | `tests/medium/publish.test.ts`, `tests/unit/person.test.ts`, dek's `tests/cli/pub-publish.test.ts` |
| App responses carry `x-frame-options: DENY`, `nosniff`, COOP same-origin, `strict-origin-when-cross-origin`, and a Permissions-Policy that turns off camera, microphone, geolocation, USB, and payment. The default CSP sets `frame-ancestors 'none'`; a response's own CSP is preserved. Both origins send HSTS (a year, `includeSubDomains`) over HTTPS. The app has no `workers.dev` or preview URL. | `src/shell/headers.ts`, `serve/src/index.ts`, `void.config.ts` | `tests/unit/shell.test.ts`, `serve/test/serve.test.ts` |
| A failed request is logged by its path, without its query, and a failed query without its values. | `src/common/http.server.ts`, `src/common/log.ts` | `tests/unit/common.test.ts` |
| `dekc pub` keeps a key per server, in the OS keychain or in a file only its owner may read (mode 0600), which it refuses otherwise. It sends the key only to that server, over HTTPS or plain HTTP to this machine, and follows no redirect. `DEK_TOKEN` goes only to `https://dek.pub`, or to the server `DEK_TOKEN_SERVER` names. | dek's `src/core/pub/store.ts`, dek's `src/core/pub/client.ts` | dek's `tests/core/pub.test.ts`, dek's `tests/cli/pub.test.ts` |
| Production secrets are in `fnox.toml`, encrypted with age to the people who run dek.pub. `bun run secrets` refuses to set the development switches. No CI job holds an age key, and infrastructure plans run only for pull requests from this repository. | `fnox.toml`, `scripts/secrets.ts`, `.github/workflows/infra.yml` | `tests/unit/secrets.test.ts` |

Not guaranteed on dek.pub:
- Overlapping updates combined with a failed final sync can leave the access file serving the previous permissions. The next successful sync on a deck change or publish repairs it.
- A link key never expires. Revoking a grant does not lock out someone who kept the key, until a new link replaces it.
- A serve token stays good for up to 10 minutes after the deck closes.
- A leaked CLI key (including one supplied as `DEK_TOKEN`) can act as its account on key-enabled routes. An operator's key can take down any talk. Session-only actions, such as changing profile settings or listing keys, still require a browser session.
- dek.pub's only rate limit of its own is on invitations. Better Auth counts its sign-in limits per isolate.
- There is no storage quota beyond each version's bound, and no limit on new accounts.
- `dekusercontent.com` is not on the Public Suffix List.
- Deleting a talk cannot be undone.

### Out of scope

- The deck author against their own machine. Their slide scripts run in their own browser and builds. On the dev server a slide script has the server's origin, so it can do what the presenter can.
- Lint's rules. They check the conventions a cooperating author follows. They are not a boundary, and markup written to slip past them is out of scope.
- A launch that skips the bin's flags, such as `bun ./node_modules/.bin/dekc`, which lets Bun read the project's `bunfig.toml` before dek starts. Also a project's `package.json` scripts, and anything it commits under `node_modules`. That includes a `dekc`, `bun`, `rumdl`, or `ffmpeg` there, which `bunx` puts first on `PATH`.
- Other processes and users on the machine. A local dev server has no password, and a client that sends no Origin may POST.
- The network between devices under `--remote`. It is plain HTTP.
- What your agent does with what it reads. dek marks which words are a ref's and shows what a person cannot see. It does not judge a ref's words or an annotation's.
- A ref's license. dek warns when there is none.
- What a plugin you installed does. Pinning its manifest pins its promise, not its code.
- What a framed deck posts reaches any page that frames it: the deck's folder name, slugs, beat ids, and picked text. A host keeps a non-public deck from being framed with `frame-ancestors`. Built pages carry no Content-Security-Policy.
- zod, dek's one runtime dependency, which your install resolves with no wait. Playwright is your own install.
- Bun's own answers to requests it refuses before dek sees them, which carry none of the headers above and no usable body.

### Known gaps

- The evaluation of a slide script's top level in lint and the dev server is not a sandbox. For a project you did not write, it is weaker than Chromium's.
- No test shows the network is off for a drawn page beyond `navigator.onLine`.
- The bin's flags depend on `env -S`, which BusyBox lacks, and are unchecked on Windows.
