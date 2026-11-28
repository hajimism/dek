# 114. Read dek.pub's cards from one query over the current versions, and leave its lists whole

Date: 2026-11-28

## Status

Accepted

Amends [74. Show a dek.pub profile's talks 24 at a time with Show more, and keep its feed at the newest 50](0074-show-a-dek-pub-profile-s-talks-24-at-a-time-with-show-more-and-keep-its-feed-at-the-newest-50.md)

Amends [54. Mail the people in a dek.pub thread, and let each mute a deck](0054-mail-the-people-in-a-dek-pub-thread-and-let-each-mute-a-deck.md)

## Context

A card is how a list shows a talk: its title, its event and date, how many slides it has, and a picture. The count and the picture come from the deck's current version. `cardsOf` read them by loading each deck's version whole, one query a deck, and parsing its slide map, which holds every slide's script. A profile page did that 24 times, a feed 50, and the landing page nine and then again for every public talk of the featured author, to pick one of them by its slug. [ADR 74](0074-show-a-dek-pub-profile-s-talks-24-at-a-time-with-show-more-and-keep-its-feed-at-the-newest-50.md) accepted "at most 24 versions" as a profile page's cost.

Issue 174 listed that and what else reads more than it shows:

- `GET /api/decks` looked up the owner and the version once for each deck, though the request had the owner already.
- `recentPublicDecks` counted decks with no version among the newest nine, which `cardsOf` then dropped, so the landing page could show fewer than nine while more were public.
- After a public comment was posted or edited, the answer was found by loading every comment on the deck and their authors.
- `listComments` filtered resolved threads in the Worker and matched each thread's replies by scanning all of them.
- `sendNotices` read each recipient's grants in a query of their own and sent the mails one after another ([ADR 54](0054-mail-the-people-in-a-dek-pub-thread-and-let-each-mute-a-deck.md) accepted "a few D1 reads per recipient").
- The lists of a deck's comments, of its public comments, of a person's decks and of the sign-up invites are not paged.

## Decision

**A list reads its cards' versions in one query.** `briefsOf` joins `versions` to the deck row that names it as current and selects the version's number, its file and picture hashes, the slide count as `json_array_length`, and the slugs in order, gathered in D1 from the slide map. No script leaves D1. A hundred decks are two queries, since one statement binds ninety IDs.

`coverOf` stays the one rule for a version's picture, a pure function over those few fields; the talk page gives it the same fields from the whole version it has.

**The rest reads what it shows:**

- `featuredTalk` finds the deck by its owner and slug.
- `recentPublicDecks` asks only for decks with a current version, as profiles ([ADR 74](0074-show-a-dek-pub-profile-s-talks-24-at-a-time-with-show-more-and-keep-its-feed-at-the-newest-50.md)) and the sitemap do.
- `GET /api/decks` reads the decks in one query and their current files in one for every ninety, with the owner the request came with.
- A public comment posted or edited is answered from its own row and its author.
- `listComments` filters by status in SQL and groups the replies by thread once.
- `sendNotices` reads the grants of all the recipients together, forty-five people a query, deals them out with `grantsNaming` as `grantsOf` would find each, and sends the mails together. Each recipient is still checked with their own grants, and each mail still goes out on its own.

**The lists stay whole.** None is paged or cut at a number.

**What was not chosen:**

- **`slide_count` and a cover column on `decks`,** as the issue proposed. Production holds rows ([ADR 94](0094-start-dek-pub-s-production-database-from-one-migration-with-check-constraints-and-its-sign-in-tokens-kept-unreadable.md)), so the columns need a backfill that writes `coverOf`'s rule a second time in SQL, in a migration no test runs against rows. From then on every writer of a version would keep two copies in step. The join reads the same facts from where they already are; if the rows D1 reads for it are ever the measured cost, the columns can be added then.
- **Paging the comments.** `CommentList` is a strict shape `dekc pub comments` reads, and `dekc pub reply 3` finds a thread by its number in the whole list. Paging is a change to the protocol and to the command, and a deck's review threads are as many as people wrote by hand.
- **A cap on a list.** A list cut at a number without saying so shows a reader, or an agent, less than there is and no sign of it. That is worse than a slow list.
- **A cap on a notice's recipients.** They are the owner, the thread's author and those who replied in it, each of whom wrote in the thread.

## Consequences

- A profile page, a feed and the landing page each read their versions in one query where they made one a deck, and send no script out of D1.
- `apps/pub/tests/medium/deck.test.ts` holds `briefsOf` to what the whole version gives, for a version above and below the current one and for more decks than a statement binds; it holds `recentPublicDecks`, `ownDeckStatuses`, and `grantsAmong` to what `grantsOf` gives each person. `tests/unit/deck.test.ts` holds `coverOf` over the few fields and `grantsNaming`.
- A deck with thousands of review threads or public comments still answers with all of them. When one does, the protocol gains a page and `dekc pub comments` a flag, in a decision of its own.
