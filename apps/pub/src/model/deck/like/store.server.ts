// Likes in D1: one row for each account that likes a talk.

import { decks, likes } from "@schema";
import { and, count, db, eq } from "void/db";
import type { LikeState } from "../../../../../../src/pub/protocol.ts";
import { now, rowFields } from "../../../common/db.server.ts";

export async function likeState(deckId: string, userId: string | null): Promise<LikeState> {
  const [total, mine] = await Promise.all([
    db.select({ n: count() }).from(likes).where(eq(likes.deckId, deckId)).get(),
    userId
      ? db
          .select({ userId: likes.userId })
          .from(likes)
          .where(and(eq(likes.deckId, deckId), eq(likes.userId, userId)))
          .get()
      : undefined,
  ]);
  return { count: total?.n ?? 0, liked: mine !== undefined };
}

/** Like the talk or take the like back; a deck deleted since it was read is liked by no one. */
export async function setLike(deckId: string, userId: string, liked: boolean): Promise<void> {
  if (liked) {
    await db
      .insert(likes)
      .select(
        db
          .select(rowFields({ deckId, userId, createdAt: now }))
          .from(decks)
          .where(eq(decks.id, deckId)),
      )
      .onConflictDoNothing();
  } else {
    await db.delete(likes).where(and(eq(likes.deckId, deckId), eq(likes.userId, userId)));
  }
}
