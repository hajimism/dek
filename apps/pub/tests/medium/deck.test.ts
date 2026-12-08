// The deck's stores against D1 and R2: what the rules in tests/unit/deck.test.ts decide, wired to
// the rows and files they read and write.

import {
  decks,
  grants,
  likes,
  mutes,
  publicComments,
  renames,
  replies,
  threads,
  versions,
} from "@schema";
import { afterEach, describe, expect, it, vi } from "vitest";
import { db, eq, sql } from "void/db";
import { IDS_PER_QUERY } from "../../src/common/chunks.ts";
import { newDeckId } from "../../src/common/ids.ts";
import { sharePatch } from "../../src/model/deck/deck.ts";
import { DECK_ROWS } from "../../src/model/deck/deletion.ts";
import { grantsNaming } from "../../src/model/deck/grant/grant.ts";
import { grantsAmong, grantsOf, share } from "../../src/model/deck/grant/store.server.ts";
import {
  accessKey,
  deckPrefix,
  versionKey,
  versionsPrefix,
} from "../../src/model/deck/serving/origin.ts";
import type { DeckAccess } from "../../src/model/deck/serving/type.ts";
import {
  createDeck,
  deckById,
  deleteDeck,
  ownDeckStatuses,
  recentPublicDecks,
  updateDeck,
  visibleDeck,
} from "../../src/model/deck/store.server.ts";
import {
  briefsOf,
  currentVersionOf,
  deleteVersionsBelow,
} from "../../src/model/deck/version/store.server.ts";
import { briefOf, coverOf } from "../../src/model/deck/version/version.ts";
import { slideMapOf } from "../unit/slide-map.ts";
import { env } from "./env.ts";
import { contextOf, owner, publishedDeck, stranger, versionRow } from "./fixtures.ts";

async function accessFile(deckId: string): Promise<DeckAccess | null> {
  return (await (await env.STORAGE.get(accessKey(deckId)))?.json<DeckAccess>()) ?? null;
}

/** Fail every write to R2 after the first `passing`, as an outage halfway through would. */
function failWritesAfter(passing: number) {
  const put = env.STORAGE.put.bind(env.STORAGE);
  let calls = 0;
  return vi.spyOn(env.STORAGE, "put").mockImplementation((...args: Parameters<R2Bucket["put"]>) => {
    calls += 1;
    return calls > passing ? Promise.reject(new Error("R2 is down")) : put(...args);
  });
}

afterEach(() => {
  vi.restoreAllMocks();
});

it("keeps foreign keys out of dek.pub's own tables after migration", async () => {
  // The account and session tables belong to Better Auth. For dek.pub's tables a guarded
  // insert checks the parent without cascading away data when D1 rebuilds a table.
  const { results } = await env.DB.prepare(
    `select t.name as child, fk."table" as parent from sqlite_master t
     join pragma_foreign_key_list(t.name) fk
     where t.type = 'table' and t.name not in ('account', 'session')`,
  ).all();
  expect(results).toEqual([]);
});

describe("the access file", () => {
  it("follows the row as a deck is made public, then private", async () => {
    const deck = await publishedDeck();
    expect(await accessFile(deck.id)).toMatchObject({ visibility: "team", current: 1 });
    await updateDeck(deck, { visibility: "public" });
    expect(await accessFile(deck.id)).toMatchObject({ visibility: "public" });
    await updateDeck(deck, { visibility: "private" });
    expect(await accessFile(deck.id)).toMatchObject({ visibility: "private" });
  });

  it("stays closed when the write after the row fails on a change that closes", async () => {
    const deck = await publishedDeck({ visibility: "public", scriptPublic: true });
    failWritesAfter(1);
    await expect(updateDeck(deck, { visibility: "private" })).rejects.toThrow("R2 is down");
    expect((await deckById(deck.id))?.visibility).toBe("private");
    expect(await accessFile(deck.id)).toMatchObject({ visibility: "private", scriptPublic: true });
  });

  it("changes nothing when the first write fails on a change that closes", async () => {
    const deck = await publishedDeck({ visibility: "public" });
    failWritesAfter(0);
    await expect(updateDeck(deck, { visibility: "private" })).rejects.toThrow("R2 is down");
    expect((await deckById(deck.id))?.visibility).toBe("public");
    expect(await accessFile(deck.id)).toMatchObject({ visibility: "public" });
  });

  it("stays closed when the write fails on a change that opens", async () => {
    const deck = await publishedDeck({ visibility: "private" });
    failWritesAfter(0);
    await expect(updateDeck(deck, { visibility: "public", embed: true })).rejects.toThrow(
      "R2 is down",
    );
    expect((await deckById(deck.id))?.visibility).toBe("public");
    expect(await accessFile(deck.id)).toMatchObject({ visibility: "private", embed: false });
  });

  it("opens again at the next change, whatever it touches, after a failed write left it closed", async () => {
    const deck = await publishedDeck({ visibility: "private" });
    failWritesAfter(0);
    await expect(updateDeck(deck, { visibility: "public" })).rejects.toThrow("R2 is down");
    vi.restoreAllMocks();
    await updateDeck(deck, { comments: "off" });
    expect(await accessFile(deck.id)).toMatchObject({ visibility: "public" });
  });
});

describe("who a deck opens to", () => {
  it("opens a team deck to its owner and is a 404 to anyone else", async () => {
    const deck = await publishedDeck();
    await expect(visibleDeck(deck.id, owner, null)).resolves.toMatchObject({
      opens: true,
    });
    await expect(visibleDeck(deck.id, stranger, null)).rejects.toMatchObject({ status: 404 });
    await expect(visibleDeck(deck.id, null, null)).rejects.toMatchObject({ status: 404 });
  });

  it("opens a deck to an address it is shared with before the grant is claimed", async () => {
    const deck = await publishedDeck({ visibility: "private" });
    await db.insert(grants).values({
      id: "g1",
      deckId: deck.id,
      email: stranger.email,
      role: "view",
      side: "guest",
    });
    await expect(visibleDeck(deck.id, stranger, null)).resolves.toMatchObject({ role: "view" });
    await expect(
      visibleDeck(deck.id, { ...stranger, emailVerified: false }, null),
    ).rejects.toMatchObject({ status: 404 });
  });

  it("opens a link deck to whoever holds its key, and to no one by a wrong one", async () => {
    const deck = await publishedDeck({ visibility: "link", linkKey: "0123456789abcdefghijklmnop" });
    await expect(visibleDeck(deck.id, null, "0123456789abcdefghijklmnop")).resolves.toBeTruthy();
    await expect(visibleDeck(deck.id, null, "0123456789abcdefghijklmnoq")).rejects.toMatchObject({
      status: 404,
    });
    await expect(visibleDeck(deck.id, null, null)).rejects.toMatchObject({ status: 404 });
  });

  it("is a 404 for a deck that is not there", async () => {
    await expect(visibleDeck("d_missing000", stranger, null)).rejects.toMatchObject({
      status: 404,
    });
  });
});

describe("what lists read of a deck", () => {
  /** Make `deck`'s current version one of three slides, the last two with pictures. */
  async function threeSlides(deck: { id: string }): Promise<void> {
    await db
      .update(versions)
      .set({
        slideMap: JSON.stringify(
          slideMapOf([
            ["intro", ["We start here."]],
            ["middle", ["Then this."]],
            ["end", ["Thanks."]],
          ]),
        ),
        files: JSON.stringify({ full: "f" }),
        shots: JSON.stringify({ end: "e", middle: "m" }),
      })
      .where(eq(versions.deckId, deck.id));
  }

  it("reads of each current version what the whole version gives, in the slides' order", async () => {
    const one = await publishedDeck();
    const three = await publishedDeck();
    await threeSlides(three);
    const unpublished = await createDeck(owner, "not-yet", "Not yet");

    const briefs = await briefsOf([one.id, three.id, unpublished.id, "d_nowhere"]);

    expect([...briefs.keys()].sort()).toEqual([one.id, three.id].sort());
    for (const deck of [one, three]) {
      const whole = await currentVersionOf(deck);
      expect(briefs.get(deck.id)).toEqual(whole && briefOf(whole));
    }
    const brief = briefs.get(three.id);
    expect(brief?.slugs).toEqual(["intro", "middle", "end"]);
    expect(brief && coverOf(three.id, brief)).toBe(`/i/${three.id}/1/s-middle`);
  });

  it("reads the version the deck is on, not one below or above it", async () => {
    const deck = await publishedDeck();
    await db.insert(versions).values({ ...versionRow(deck.id, 2), files: '{"cover":"c"}' });
    expect((await briefsOf([deck.id])).get(deck.id)).toMatchObject({ n: 1, files: {} });
    await db.update(decks).set({ currentVersion: 2 }).where(eq(decks.id, deck.id));
    expect((await briefsOf([deck.id])).get(deck.id)).toMatchObject({ n: 2, files: { cover: "c" } });
  });

  it("reads more decks than one statement binds", async () => {
    // The rows go in as one batch: made one by one through createDeck, they took long enough on
    // a busy runner to time the test out.
    const made = Array.from({ length: IDS_PER_QUERY + 5 }, () => newDeckId());
    const rows = made.flatMap((id, i) => [
      db.insert(decks).values({
        id,
        ownerId: owner.id,
        slug: `many-${i}`,
        title: "Many",
        visibility: "team",
        currentVersion: 1,
      }),
      db.insert(versions).values(versionRow(id, 1)),
    ]);
    await db.batch(rows as [(typeof rows)[number], ...typeof rows]);
    expect((await briefsOf(made)).size).toBe(made.length);
  });

  it("counts among the newest public decks only those with a version", async () => {
    const old = await publishedDeck({ visibility: "public" });
    const unpublished = await createDeck(owner, "not-yet", "Not yet");
    await updateDeck(unpublished, { visibility: "public" });
    await publishedDeck({ visibility: "link" });

    expect((await recentPublicDecks(1)).map((deck) => deck.id)).toEqual([old.id]);
  });

  it("tells the CLI of every deck its owner has, with its current files", async () => {
    const published = await publishedDeck();
    await db
      .update(versions)
      .set({ files: JSON.stringify({ full: "f" }) })
      .where(eq(versions.deckId, published.id));
    const unpublished = await createDeck(owner, "not-yet", "Not yet");

    const statuses = await ownDeckStatuses(owner);

    expect(statuses.map((status) => status.id).sort()).toEqual(
      [published.id, unpublished.id].sort(),
    );
    expect(statuses.find((status) => status.id === published.id)).toMatchObject({
      owner: owner.handle,
      current: 1,
      files: { full: "f" },
    });
    expect(statuses.find((status) => status.id === unpublished.id)).toMatchObject({
      current: null,
      files: {},
    });
    expect(await ownDeckStatuses(stranger)).toEqual([]);
  });
});

describe("the grants of several people", () => {
  it("reads together what each would be given alone, by account or by a verified address", async () => {
    const deck = await publishedDeck();
    const other = await publishedDeck();
    const unverified = { ...stranger, id: "u3", email: "kato@example.com", emailVerified: false };
    await db.insert(grants).values([
      { id: "g_owner", deckId: deck.id, userId: owner.id, role: "comment" },
      { id: "g_mail", deckId: deck.id, email: stranger.email, role: "view" },
      { id: "g_both", deckId: deck.id, userId: stranger.id, role: "comment", side: "team" },
      { id: "g_unverified", deckId: deck.id, email: unverified.email, role: "view" },
      { id: "g_other", deckId: other.id, userId: stranger.id, role: "view" },
    ]);

    const rows = await grantsAmong(deck.id, [owner, stranger, unverified]);

    expect(rows.map((row) => row.id).sort()).toEqual(["g_both", "g_mail", "g_owner"]);
    for (const person of [owner, stranger, unverified]) {
      expect(
        grantsNaming(rows, person)
          .map((row) => row.id)
          .sort(),
      ).toEqual((await grantsOf(deck.id, person)).map((row) => row.id).sort());
    }
    expect(grantsNaming(rows, unverified)).toEqual([]);
    expect(await grantsAmong(deck.id, [])).toEqual([]);
  });
});

describe("sharing a deck", () => {
  it("shares it once with each person, changes a share in place, and never a deleted deck", async () => {
    const c = contextOf();
    const deck = await publishedDeck();
    const first = await share(c, deck, { handle: stranger.handle });
    expect(first).toMatchObject({
      grant: { who: stranger.handle, role: "view", side: "guest" },
      invite: { to: stranger.email, byEmail: false },
    });
    const again = await share(c, deck, { handle: stranger.handle }, "comment", "team");
    expect(again).toMatchObject({
      grant: { id: first.grant.id, role: "comment", side: "team" },
      invite: null,
    });
    const kept = await share(c, deck, { handle: stranger.handle });
    expect(kept.grant).toMatchObject({ id: first.grant.id, role: "comment", side: "team" });
    const byMail = await share(c, deck, { email: "kato@example.com" }, "comment");
    expect(byMail).toMatchObject({
      grant: { who: "kato@example.com", role: "comment" },
      invite: { to: "kato@example.com", byEmail: true },
    });
    expect(await db.select().from(grants).all()).toHaveLength(2);

    await deleteDeck(deck);
    await expect(share(c, deck, { email: "late@example.com" })).rejects.toMatchObject({
      status: 404,
    });
    expect(await db.select().from(grants).all()).toEqual([]);
  });
});

describe("link keys", () => {
  it("keeps the key the first of two requests gave a deck made link at once", async () => {
    const deck = await publishedDeck();
    const [one, two] = [
      sharePatch(deck, { visibility: "link" }),
      sharePatch(deck, { visibility: "link" }),
    ];
    expect(one.firstLinkKey).not.toBe(two.firstLinkKey);

    const first = await updateDeck(deck, one);
    const second = await updateDeck(deck, two);

    expect(first.linkKey).toBe(one.firstLinkKey);
    expect(second.linkKey).toBe(one.firstLinkKey);
    expect(second.visibility).toBe("link");
  });

  it("replaces the key when a new link is asked for", async () => {
    const deck = await updateDeck(
      await publishedDeck(),
      sharePatch({ linkKey: null }, { visibility: "link" }),
    );
    const renewed = await updateDeck(deck, sharePatch(deck, { newLink: true }));
    expect(renewed.linkKey).toMatch(/^[0-9a-z]{26}$/);
    expect(renewed.linkKey).not.toBe(deck.linkKey);
  });
});

describe("deleting a deck", () => {
  /** A row in every table DECK_ROWS names, for `deckId`. */
  async function fill(deckId: string): Promise<void> {
    const thread = `t_${deckId}`;
    await db.insert(threads).values({
      id: thread,
      deckId,
      number: 1,
      n: 1,
      slug: "intro",
      step: "0",
      targets: "[]",
      text: "Nice.",
      authorId: stranger.id,
    });
    await db
      .insert(replies)
      .values({ id: `r_${deckId}`, threadId: thread, text: "Thanks.", authorId: owner.id });
    await db
      .insert(publicComments)
      .values({ id: `p_${deckId}`, deckId, authorId: stranger.id, text: "Hi." });
    await db.insert(likes).values({ deckId, userId: stranger.id });
    await db.insert(mutes).values({ deckId, userId: stranger.id });
    await db
      .insert(grants)
      .values({ id: `g_${deckId}`, deckId, userId: stranger.id, role: "view" });
    await db
      .insert(renames)
      .values({ deckId, fromSlug: "a", toSlug: "intro", at: "2026-11-01", n: 1 });
    await env.STORAGE.put(versionKey(deckId, 1, "full.html"), "<p>full</p>");
  }

  async function rowsOf(deckId: string): Promise<Record<string, number>> {
    const counts: Record<string, number> = {};
    for (const rows of DECK_ROWS) {
      const where =
        "through" in rows
          ? sql`${sql.identifier(rows.column)} in (select id from ${sql.identifier(rows.through)} where deck_id = ${deckId})`
          : sql`${sql.identifier(rows.column)} = ${deckId}`;
      const found = await db.get<{ n: number }>(
        sql`select count(*) as n from ${sql.identifier(rows.table)} where ${where}`,
      );
      counts[rows.table] = found?.n ?? 0;
    }
    return counts;
  }

  it("takes every row and every file of the deck, and nothing of another", async () => {
    const gone = await publishedDeck({ visibility: "public" });
    const kept = await publishedDeck({ visibility: "public" });
    await fill(gone.id);
    await fill(kept.id);
    expect(Object.values(await rowsOf(gone.id)).every((n) => n > 0)).toBe(true);

    await deleteDeck(gone);

    expect(Object.values(await rowsOf(gone.id)).every((n) => n === 0)).toBe(true);
    expect((await env.STORAGE.list({ prefix: deckPrefix(gone.id) })).objects).toEqual([]);
    expect(Object.values(await rowsOf(kept.id)).every((n) => n > 0)).toBe(true);
    expect(await accessFile(kept.id)).toMatchObject({ visibility: "public" });
  });

  it("puts the access file back when the rows do not go", async () => {
    const deck = await publishedDeck({ visibility: "public" });
    await fill(deck.id);
    // D1 refuses the last statement of the batch, so it takes back the ones before it.
    await db.run(
      sql`create trigger decks_stay before delete on decks begin select raise(abort, 'D1 is down'); end`,
    );
    try {
      await expect(deleteDeck(deck)).rejects.toThrow("D1 is down");
    } finally {
      await db.run(sql`drop trigger decks_stay`);
    }

    expect(Object.values(await rowsOf(deck.id)).every((n) => n > 0)).toBe(true);
    expect(await accessFile(deck.id)).toMatchObject({ visibility: "public", current: 1 });
  });
});

describe("deleting older versions", () => {
  it("takes the files and rows below n, and leaves n and above", async () => {
    const deck = await publishedDeck();
    for (const n of [2, 3, 4]) {
      await db.insert(versions).values(versionRow(deck.id, n));
    }
    for (const n of [1, 2, 3, 4, 12]) {
      await env.STORAGE.put(versionKey(deck.id, n, "full.html"), `<p>${n}</p>`);
    }

    await deleteVersionsBelow(deck.id, 3);

    const left = (await env.STORAGE.list({ prefix: versionsPrefix(deck.id) })).objects;
    expect(left.map((object: R2Object) => object.key).sort()).toEqual(
      [3, 4, 12].map((n) => versionKey(deck.id, n, "full.html")).sort(),
    );
    const rows = await db
      .select({ n: versions.n })
      .from(versions)
      .where(eq(versions.deckId, deck.id));
    expect(rows.map((row) => row.n).sort()).toEqual([3, 4]);
  });
});
