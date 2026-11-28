// Where a deck lives: /@handle/slug, which a `link` deck opens at only with ?key=.

import { talkPath } from "../../../../../src/pub/paths.ts";
import type { ShareRequest } from "../../../../../src/pub/protocol.ts";
import { newLinkKey } from "../../common/ids.ts";
import type { Deck, DeckPatch } from "./type.ts";

type Keyed = Pick<Deck, "visibility" | "linkKey">;

export { talkPath };

/** The key a `link` deck's URLs carry; none for any other visibility, which opens without it. */
export function linkKeyOf(deck: Keyed): string | null {
  return deck.visibility === "link" ? deck.linkKey : null;
}

/** `path` carrying `key` as `key=`, after any query it has; `path` alone when there is no key. */
export function keyed(path: string, key: string | null): string {
  return key === null ? path : `${path}${path.includes("?") ? "&" : "?"}key=${key}`;
}

/** The path a talk is shared at: a `link` one's carries its key, the others' are bare. */
export function talkHref(handle: string, deck: Keyed & Pick<Deck, "slug">): string {
  return keyed(talkPath(handle, deck.slug), linkKeyOf(deck));
}

/**
 * `href` with `key` as its `key=`, in place of any other it has, its path, query and fragment
 * kept; `href` itself when there is no key. The talk page shows a `link` talk's key in the
 * address bar to those who opened it by their standing, so the address they copy opens it for
 * others too.
 */
export function withLinkKey(href: string, key: string | null): string {
  if (key === null) {
    return href;
  }
  const url = new URL(href);
  url.searchParams.set("key", key);
  return url.href;
}

/**
 * The columns a share request changes: its settings, and a new link key when it asks for one or
 * makes the deck `link` for the first time. A key outlives a change to another visibility, so the
 * URL given out before opens again when the deck is `link` again. A key asked for replaces the
 * deck's; one made because the deck had none as it was read is its `firstLinkKey`, which the row
 * takes only if it still has none, so another request that got there first keeps the key it made.
 */
export function sharePatch(deck: Pick<Deck, "linkKey">, request: ShareRequest): DeckPatch {
  const { newLink, ...settings } = request;
  if (newLink === true) {
    return { ...settings, linkKey: newLinkKey() };
  }
  return settings.visibility === "link" && deck.linkKey === null
    ? { ...settings, firstLinkKey: newLinkKey() }
    : settings;
}

/** The talk a setting names as `@handle/slug`, else null. */
export function talkNamed(name: string): { segment: string; slug: string } | null {
  const match = /^(@[^/]+)\/([a-z0-9][a-z0-9-]*)$/.exec(name.trim());
  return match?.[1] && match[2] ? { segment: match[1], slug: match[2] } : null;
}
