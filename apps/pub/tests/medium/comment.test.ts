// The comment store against D1: the counters a thread takes its number from, and the lists it
// asks for in parts, which only a real D1 shows right or wrong.

import { decks, likes, mutes, publicComments, replies, threads } from "@schema";
import { describe, expect, it } from "vitest";
import { db, eq } from "void/db";
import { mutedAmong, setMuted } from "../../src/model/comment/mute.server.ts";
import {
  addReply,
  openThread,
  repliesOf,
  visibleThread,
  widenThread,
} from "../../src/model/comment/store.server.ts";
import { setLike } from "../../src/model/deck/like/store.server.ts";
import {
  deletePublic,
  findPublic,
  postPublic,
} from "../../src/model/deck/public-comment/store.server.ts";
import { deleteDeck } from "../../src/model/deck/store.server.ts";
import { owner, publishedDeck, stranger } from "./fixtures.ts";

const comment = (scope: "team" | "shared") => ({
  anchor: { slug: "intro", step: "0", targets: [] },
  text: "Nice.",
  scope,
});

async function numbers(deckId: string, scope: "team" | "shared"): Promise<number[]> {
  const rows = await db
    .select({ number: threads.number, scope: threads.scope })
    .from(threads)
    .where(eq(threads.deckId, deckId));
  return rows
    .filter((row) => row.scope === scope)
    .map((row) => row.number)
    .sort((a, b) => a - b);
}

describe("thread numbers", () => {
  it("gives threads opened at once a number each, with no gap, one count for each scope", async () => {
    const deck = await publishedDeck();
    await Promise.all([
      ...Array.from({ length: 5 }, () => openThread(deck, owner, "team", comment("team"))),
      ...Array.from({ length: 3 }, () => openThread(deck, owner, "team", comment("shared"))),
    ]);
    expect(await numbers(deck.id, "team")).toEqual([1, 2, 3, 4, 5]);
    expect(await numbers(deck.id, "shared")).toEqual([1, 2, 3]);
  });

  it("gives a team thread shared twice at once the next shared number, once", async () => {
    const deck = await publishedDeck();
    await openThread(deck, owner, "team", comment("shared"));
    const id = await openThread(deck, owner, "team", comment("team"));
    const thread = await visibleThread(deck, owner, null, "team", id);
    await Promise.all([widenThread(thread), widenThread(thread)]);
    expect(await numbers(deck.id, "shared")).toEqual([1, 2]);
    await openThread(deck, owner, "team", comment("shared"));
    expect(await numbers(deck.id, "shared")).toEqual([1, 2, 3]);
  });
});

describe("what is written under a deck that has gone", () => {
  it("opens no thread on a deleted deck, and says the deck is not there", async () => {
    const deck = await publishedDeck();
    // The deck as a request read it, deleted before the request writes; its version stays so that
    // the thread would still have one to be opened on.
    await db.delete(decks).where(eq(decks.id, deck.id));

    await expect(openThread(deck, owner, "team", comment("shared"))).rejects.toMatchObject({
      status: 404,
    });
    expect(await db.select().from(threads).all()).toEqual([]);
  });

  it("spends no number on a thread that could not be written", async () => {
    const deck = await publishedDeck();
    await openThread(deck, owner, "team", comment("shared"));
    // The number the next thread would take, held by a row already, so its insert is refused.
    await db.insert(threads).values({
      id: "t_taken",
      deckId: deck.id,
      number: 2,
      scope: "shared",
      n: 1,
      slug: "intro",
      step: "0",
      targets: "[]",
      text: "Here first.",
      authorId: stranger.id,
    });

    await expect(openThread(deck, owner, "team", comment("shared"))).rejects.toThrow();

    const counter = await db
      .select({ next: decks.nextThread })
      .from(decks)
      .where(eq(decks.id, deck.id))
      .get();
    expect(counter?.next).toBe(2);
    await db.delete(threads).where(eq(threads.id, "t_taken"));
    await openThread(deck, owner, "team", comment("shared"));
    expect(await numbers(deck.id, "shared")).toEqual([1, 2]);
  });

  it("adds no reply to a thread deleted with its deck", async () => {
    const deck = await publishedDeck();
    const id = await openThread(deck, owner, "team", comment("shared"));
    const thread = await visibleThread(deck, owner, null, "team", id);
    await addReply(thread, stranger, "Thanks.");
    await deleteDeck(deck);

    await expect(addReply(thread, stranger, "And again.")).rejects.toMatchObject({ status: 404 });
    expect(await db.select().from(replies).all()).toEqual([]);
  });

  it("posts no public comment on a deleted deck, and no reply to a deleted comment", async () => {
    const deck = await publishedDeck({ visibility: "public" });
    const top = await postPublic(deck.id, stranger, { text: "Hi." });
    const reply = await postPublic(deck.id, owner, { text: "Hello.", parentId: top });
    expect((await findPublic(deck.id, reply)).parentId).toBe(top);
    await expect(
      postPublic(deck.id, stranger, { text: "Nested.", parentId: reply }),
    ).rejects.toMatchObject({ status: 422, code: "nested_reply" });

    await deletePublic(await findPublic(deck.id, top));
    await expect(
      postPublic(deck.id, owner, { text: "Too late.", parentId: top }),
    ).rejects.toMatchObject({ status: 404 });

    await deleteDeck(deck);
    await expect(postPublic(deck.id, stranger, { text: "Anyone?" })).rejects.toMatchObject({
      status: 404,
    });
    expect(await db.select().from(publicComments).all()).toEqual([]);
  });

  it("likes and mutes a deck once, and a deleted deck not at all", async () => {
    const deck = await publishedDeck({ visibility: "public" });
    await Promise.all([
      setLike(deck.id, stranger.id, true),
      setLike(deck.id, stranger.id, true),
      setMuted(stranger.id, deck.id, true),
      setMuted(stranger.id, deck.id, true),
    ]);
    expect(await db.select().from(likes).all()).toHaveLength(1);
    expect(await db.select().from(mutes).all()).toHaveLength(1);

    await deleteDeck(deck);
    await setLike(deck.id, stranger.id, true);
    await setMuted(stranger.id, deck.id, true);
    expect(await db.select().from(likes).all()).toEqual([]);
    expect(await db.select().from(mutes).all()).toEqual([]);
  });
});

describe("a thread by its ID", () => {
  it("is a 404 to someone the deck is not shared with, though the deck is public", async () => {
    const deck = await publishedDeck({ visibility: "public" });
    const id = await openThread(deck, owner, "team", comment("shared"));
    await expect(visibleThread(deck, owner, null, "team", id)).resolves.toMatchObject({ id });
    await expect(visibleThread(deck, stranger, "view", "guest", id)).resolves.toMatchObject({ id });
    await expect(visibleThread(deck, stranger, null, "guest", id)).rejects.toMatchObject({
      status: 404,
    });
    await expect(visibleThread(deck, null, null, "guest", id)).rejects.toMatchObject({
      status: 404,
    });
  });

  it("is a 404 to the guests' side for a team thread", async () => {
    const deck = await publishedDeck();
    const id = await openThread(deck, owner, "team", comment("team"));
    await expect(visibleThread(deck, stranger, "comment", "guest", id)).rejects.toMatchObject({
      status: 404,
    });
  });
});

describe("mutes", () => {
  it("finds who muted a deck among more people than D1 binds to one statement", async () => {
    const deck = await publishedDeck();
    const people = Array.from({ length: 250 }, (_, i) => `u${i}`);
    const muted = people.filter((_, i) => i % 7 === 0);
    for (const userId of muted) {
      await db.insert(mutes).values({ userId, deckId: deck.id });
    }
    expect([...(await mutedAmong(deck.id, people))].sort()).toEqual([...muted].sort());
  });
});

describe("replies", () => {
  it("finds the replies to more threads than D1 binds to one statement, each thread's in order", async () => {
    const deck = await publishedDeck();
    const ids = await Promise.all(
      Array.from({ length: 120 }, () => openThread(deck, owner, "team", comment("team"))),
    );
    for (const [i, threadId] of ids.entries()) {
      for (const n of [2, 1]) {
        await db.insert(replies).values({
          id: `r${i}_${n}`,
          threadId,
          text: `reply ${n}`,
          authorId: owner.id,
          createdAt: `2026-11-15T00:00:0${n}.000Z`,
        });
      }
    }
    const found = await repliesOf(ids);
    expect(found).toHaveLength(240);
    for (const threadId of [ids[0], ids[119]]) {
      expect(
        found.filter((reply) => reply.threadId === threadId).map((reply) => reply.text),
      ).toEqual(["reply 1", "reply 2"]);
    }
  });
});
