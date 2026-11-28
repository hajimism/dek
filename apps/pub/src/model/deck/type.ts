// A deck is a talk on dek.pub: who owns it, who may see it, and the version readers get.

import type { decks } from "@schema";
import type { GrantRole, GrantSide, TalkCard } from "../../../../../src/pub/protocol.ts";

export type Deck = typeof decks.$inferSelect;

/**
 * Where a person stands with a deck: whether it opens to them, the role their grants give them,
 * and the side of the work they are on.
 */
export type Standing = { opens: boolean; role: GrantRole | null; side: GrantSide };

/**
 * What may change on a deck after it is made. `linkKey` replaces the deck's key; `firstLinkKey` is
 * the key it gets only if it has none when the change is written.
 */
export type DeckPatch = Partial<
  Pick<Deck, "visibility" | "scriptPublic" | "embed" | "comments" | "linkKey">
> & { firstLinkKey?: string };

/** A talk as a list shows it: on the landing page, a profile, under "more by". */
export type { TalkCard };
