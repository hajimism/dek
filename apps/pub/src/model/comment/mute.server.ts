// The decks whose comments a person has asked to hear nothing of by mail.

import { decks, mutes } from "@schema";
import { and, db, eq, inArray } from "void/db";
import { chunks, IDS_PER_QUERY } from "../../common/chunks.ts";
import { now, rowFields } from "../../common/db.server.ts";

export async function isMuted(userId: string, deckId: string): Promise<boolean> {
  return (await mutedAmong(deckId, [userId])).has(userId);
}

/** Of `userIds`, those who muted the deck. */
export async function mutedAmong(deckId: string, userIds: readonly string[]): Promise<Set<string>> {
  if (userIds.length === 0) {
    return new Set();
  }
  const rows = await Promise.all(
    chunks(userIds, IDS_PER_QUERY).map((ids) =>
      db
        .select({ userId: mutes.userId })
        .from(mutes)
        .where(and(eq(mutes.deckId, deckId), inArray(mutes.userId, ids)))
        .all(),
    ),
  );
  return new Set(rows.flat().map((row) => row.userId));
}

/** Mute the deck's comments or hear of them again; a deck deleted since it was read is muted by no one. */
export async function setMuted(userId: string, deckId: string, muted: boolean): Promise<void> {
  if (muted) {
    await db
      .insert(mutes)
      .select(
        db
          .select(rowFields({ userId, deckId, createdAt: now }))
          .from(decks)
          .where(eq(decks.id, deckId)),
      )
      .onConflictDoNothing();
  } else {
    await db.delete(mutes).where(and(eq(mutes.userId, userId), eq(mutes.deckId, deckId)));
  }
}
