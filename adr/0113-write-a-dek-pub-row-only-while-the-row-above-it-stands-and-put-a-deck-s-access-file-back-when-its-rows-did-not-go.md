# 113. Write a dek.pub row only while the row above it stands, and put a deck's access file back when its rows did not go

Date: 2026-11-28

## Status

Accepted

Amends [82. Let a dek.pub talk be deleted for good by its owner, and taken down by an operator](0082-let-a-dek-pub-talk-be-deleted-for-good-by-its-owner-and-taken-down-by-an-operator.md)

Amends [81. Open a dek.pub link talk only with the key its URL carries](0081-open-a-dek-pub-link-talk-only-with-the-key-its-url-carries.md)

## Context

dek.pub's tables carry no foreign keys: [ADR 82](0082-let-a-dek-pub-talk-be-deleted-for-good-by-its-owner-and-taken-down-by-an-operator.md) deletes a deck by the list `DECK_ROWS`, and [ADR 94](0094-start-dek-pub-s-production-database-from-one-migration-with-check-constraints-and-its-sign-in-tokens-kept-unreadable.md) kept them out of the one migration production started from. Every write to a row below a deck (a thread, a reply, a public comment, a like, a mute, a grant) read the deck first and wrote after, in a statement of its own. Issue 172 walked those two steps and what else a deck's writes leave half done:

- **A row written under a deck that had gone.** A deck deleted between the read and the write left a thread, a reply, a public comment, a like, a mute or a grant that nothing deletes, since `DECK_ROWS` had already run. `openThread` took its number in one statement and inserted the thread in the next: with the deck gone the counter gave nothing, the thread took number 1, and a thread that failed to insert had spent its number.
- **A deck with rows and no access file.** `deleteInOrder` takes the access file away, then deletes the rows. If the rows did not go, the file stayed away, and the serve Worker answered the deck's builds with 404 to its owner too until the next change to the deck.
- **A version recorded with the file still on the one before.** `recordVersion` commits the version, then writes the access file. If that write failed, the publish answered 500 for a version that was recorded, a public deck's readers were handed `/v/n/` and got 404, and a second `dekc pub publish` was refused as stale.
- **A link key replaced by a request that never asked.** `sharePatch` made a key when the deck, as the request read it, had none, and `updateDeck` wrote it. Two requests that made a deck `link` at once both made a key, and the second replaced the first, which its owner may already have handed out ([ADR 81](0081-open-a-dek-pub-link-talk-only-with-the-key-its-url-carries.md)).

The issue also proposed `FOREIGN KEY … ON DELETE CASCADE`, and named a race in `writeAccess`, which reads the file's ETag before the row.

## Decision

**A row below another is written by `INSERT … SELECT` from the row above it,** so it is written only while that row stands, in the one statement. `rowFields` in `apps/pub/src/common/db.server.ts` gives a row as the fields of such a SELECT, as `recordVersion` already wrote a version only while the deck was on its base.

- `openThread` is one `db.batch`, which D1 runs as a transaction: the deck's counter for the thread's scope goes up, and the thread is inserted from the deck's row with the number the counter passed. With the deck gone it writes nothing and answers 404; a thread that cannot be inserted takes the counter back with it.
- `addReply` inserts from the thread's row, `postPublic` from the deck's and, for a reply, only while the comment it answers is still a top-level one on that deck. Each answers 404 when nothing was written.
- `setLike`, `setMuted` and `share` insert from the deck's row. A like or a mute of a deck that has gone writes nothing and says nothing, as one made twice does; `share` answers 404.

**`deleteInOrder` puts the access file back when the rows did not go.** Its steps gain `restoreAccess`, which `deleteDeck` gives as `syncAccess`: it reads the row, so it writes what the row allows and nothing if the batch took the deck after all. The failure is still thrown; one in the restore is logged beside it.

**A publish whose version was recorded writes the access file once more** before it gives up. If that write succeeds the publish answers as any other; if not it fails as before, and the next publish or change to the deck writes the file ([ADR 87](0087-close-in-a-dek-pub-deck-s-access-file-before-its-row-changes-and-open-it-only-after.md)). The order stays row, then file.

**A key made because the deck had none is the patch's `firstLinkKey`,** which `updateDeck` writes as `coalesce(link_key, ?)`: the row decides, so the first request's key stays. A key asked for with `newLink` still replaces the deck's. `sharePatch` remains the one place a key is made.

**What was not chosen:**

- **Foreign keys, with or without `ON DELETE CASCADE`.** ADR 82 and ADR 94 decided against them, and what they said still holds: SQLite adds a key only by rebuilding the table, production holds rows now ([ADR 95](0095-make-dek-pub-s-official-account-dek-by-hand-with-no-sign-in-and-publish-the-sample-decks-from-it.md)), and on D1, where keys are always enforced, rebuilding a table that others cascade from deletes their rows. The guarded inserts close the gap the keys were wanted for without a rebuild.
- **Reading the row before the file's ETag in `writeAccess`.** That is the wrong way round for a compare-and-swap: a writer holding an old row could then replace a newer file and never be told. What remains is the case ADR 87 names and accepts, a plain write of the file landing between the two steps of a change that closes something, when that change then fails at its last step. Closing it needs the file to say that it is held narrow and by whom, which is a decision of its own.
- **A sweep that looks for decks whose file and row disagree.** Every publish and every change to a deck writes the file from the row already; a sweep would be a second writer of the file with no request behind it.

## Consequences

- `apps/pub/tests/medium/` holds each of these against D1 and R2: a thread, a reply, a public comment, a like, a mute and a grant under a deleted deck; a counter that keeps its number when the thread is refused; the access file after a deletion D1 refused; two requests making one deck `link`; a publish whose first write of the access file fails. `tests/unit/deck.test.ts` holds `deleteInOrder`'s new step.
- The medium tests gain `accountsOf` and `contextOf` in their fixtures, which answer the person store's three lookups from a list. [ADR 88](0088-test-dek-pub-s-decisions-as-pure-functions-in-node-and-its-stores-against-d1-and-r2-in-workerd.md) left stores that ask Better Auth who someone is untested there; `share` and `publish` are tested now, and sign-in itself stays with the unit tests that run Better Auth.
- A request that loses to a deletion is told 404 where it was told 200 or 201 before. No client relied on the row it was told of, since nothing could read it.
- `share` still takes one of the owner's invitations before it finds the deck gone. The count is a limit on mail, and the window gives it back in a day.
