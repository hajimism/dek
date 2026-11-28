# 115. Bound a dek.pub manifest and every JSON body by their bytes, and keep a version one upload

Date: 2026-11-28

## Status

Accepted

Amends [47. Put a talk on dek.pub with the dekc pub commands](0047-put-a-talk-on-dek-pub-with-the-dekc-pub-commands.md)

Amends [69. Bound a dek.pub deck's title, description and version message, and check them in dekc pub publish](0069-bound-a-dek-pub-deck-s-title-description-and-version-message-and-check-them-in-dekc-pub-publish.md)

## Context

A version reaches dek.pub as one multipart request to `POST /api/decks/:id/versions` ([ADR 47](0047-put-a-talk-on-dek-pub-with-the-dekc-pub-commands.md)): the manifest, the builds, and a picture for each slide. The server refuses a request that does not say its length, or says more than 50 MiB and 4 MiB of overhead, and then reads the whole form into memory. Issue 173 asked whether that fits a Cloudflare Worker:

- **Memory.** An isolate has 128 MB. One upload is at most 54 MiB as sent, so one publish fits; two on one isolate at once may not.
- **Subrequests.** A version of 1000 slides is 1005 writes to R2, one after another, beside some thirty reads and writes of D1 and of the access file. The issue put the limit at 1000 a request. Cloudflare's limits page, as of 2026-11-25, counts a call to R2 or D1 as a subrequest and gives a Worker 1,000 of them to Cloudflare's own services on the free plan, and 10,000 on the paid plan, which the Worker's configuration can raise. So the limit the issue names is the free plan's. dek.pub's mail waits on the paid plan, as the list of what is left to do in `apps/pub` says, so that is the plan it is meant to run on.
- **Fields with no bound.** The manifest's slide map, with every script, and its renames had no bound but the request's length, so a manifest could be all of the 54 MiB: parsed whole, written to a D1 row, and each rename new to the server an `INSERT` in the batch that records the version. [ADR 69](0069-bound-a-dek-pub-deck-s-title-description-and-version-message-and-check-them-in-dekc-pub-publish.md) left those fields unbounded because the version's size bounds them.
- **JSON bodies.** `jsonBody` read a body of any length before its schema refused it.

## Decision

**A version's manifest holds 4 MiB at most,** `MAX_MANIFEST_BYTES` in `src/pub/protocol.ts`, counted as the JSON sent. The server refuses more with 413 `too_large` before it parses the manifest, and `dekc pub publish` refuses it before any request, naming `script.md` and saying that the scripts make most of a manifest. The request may be 1 MiB longer than the manifest and the files together, for the multipart framing.

This is the bound ADR 69 left to the version's size, made thirteen times tighter: it bounds every field of the manifest that has none of its own, the slide map D1 keeps, and the renames a publish can record.

**A JSON body holds 1 MiB at most,** `MAX_JSON_BYTES` in `apps/pub/src/common/http.server.ts`. `jsonBody` refuses a body that says it is longer without reading it, and stops reading one that turns out longer, with 413 `too_large`. The largest body the API takes, a list of sign-up invites or a comment with its quoted passages, is a few hundred kibibytes at the most its schema allows.

**`PROTOCOL_VERSION` stays 2.** ADR 69 says lowering a bound needs a new version, which is true of a bound a client may rely on. The longest script among the sample decks is 12 kB; a manifest of 4 MiB is some two million characters of script, since the manifest carries each script whole and again by paragraph, and no talk is that long. The limits are on how much is sent, like the 413 a version over 50 MiB gets, and both come with a message that says the limit.

**A version stays one upload.** The server writes its files one after another as before.

**What was not chosen:**

- **An upload session, a request for each file and one to finish, or URLs signed for R2.** Either keeps the files out of the Worker's memory and spreads the writes over many requests. Either is also a new publish protocol beside the old one, which the released `dekc` 0.7 and 0.8 still speak, and signed URLs need R2 access keys the app does not hold. The limit that made it urgent is the free plan's: on the paid plan 1005 writes are a tenth of what one invocation may make. It is worth doing when memory is measured to be the problem, as a decision of its own.
- **A bound on each string and list of the slide map.** The slide map is also what `dekc build --json` prints and what the server reads back from D1, so a bound there reaches a contract and stored rows. The byte bound covers the same fields without either.
- **Fewer than 1000 slides.** The bound is in the protocol and in `dekc build --json`, and lowering it would refuse rows already stored.
- **Packing the pictures into one object.** It would cut the writes to six, and add a second way a picture is stored and served for the versions already there. With the limit at 10,000 there is nothing it buys.

## Consequences

- `apps/pub/tests/medium/publish.test.ts` runs `publish` against D1 and R2 through a Hono app, as the route does: each refusal (411, 413 for the request and for the manifest, 409, 415, and 422 for a missing file, an unknown slide and a wrong hash) keeps nothing and takes no number; an upload that passes writes every file and the access file; one whose files cannot all be written leaves none. It also holds `jsonBody`'s bound, for a body that says its length and one that does not. None of this was tested before, end to end included.
- `tests/cli/pub-publish.test.ts` checks that `dekc pub publish` stops before any request when the manifest is too large.
- Two publishes of about 50 MiB on one isolate at once can still pass 128 MB. The CLI reports the 500 and the publish can be made again; the number the first took is skipped ([ADR 71](0071-keep-only-a-dek-pub-deck-s-current-version-and-show-a-deck-to-its-team-alone-until-its-visibility-reaches-its-guests.md)).
- On the free plan, a version of more than some 960 slides with pictures passes the 1,000 calls one invocation may make, and its publish fails partway: the files written are deleted and its number is skipped, as for any publish cut short. No deck near that size has been published.
