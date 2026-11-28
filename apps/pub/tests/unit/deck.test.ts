import { describe, expect, it, vi } from "vitest";
import { getTableConfig, type SQLiteTable } from "void/schema-d1";
import {
  CreateDeckRequest,
  DeckId,
  PROTOCOL_MIN_VERSION,
  PROTOCOL_VERSION,
} from "../../../../src/pub/protocol.ts";
import * as schema from "../../db/schema.ts";
import { newDeckId, newLinkKey, sameKey } from "../../src/common/ids.ts";
import {
  canComment,
  canDelete,
  canManage,
  canSeeScript,
  canView,
  type DeckRules,
  type OpeningRules,
  opensWithoutGrant,
  sideOf,
  standingOn,
  versionStanding,
} from "../../src/model/deck/access.ts";
import {
  keyed,
  sharePatch,
  talkHref,
  talkNamed,
  talkPath,
  withLinkKey,
} from "../../src/model/deck/deck.ts";
import { DECK_ROWS, deleteInOrder } from "../../src/model/deck/deletion.ts";
import { newRenames, readManifest } from "../../src/model/deck/feature/publish/manifest.ts";
import { slideChanges } from "../../src/model/deck/feature/publish/slide-diff.ts";
import { sitemapOf } from "../../src/model/deck/feature/sitemap/sitemap.ts";
import {
  boxToPercent,
  readDeckMessage,
  withSlide,
} from "../../src/model/deck/feature/talk/embed.ts";
import { readingSlug } from "../../src/model/deck/feature/talk/reading.ts";
import {
  granteeOf,
  grantsNaming,
  INVITATION_WINDOW_MS,
  INVITATIONS_PER_WINDOW,
  invitationsFreeAt,
  invitationWindowStart,
  strongestRole,
  utcMinute,
  widestSide,
} from "../../src/model/deck/grant/grant.ts";
import { invitationMail } from "../../src/model/deck/grant/invite.ts";
import { canLike } from "../../src/model/deck/like/like.ts";
import {
  canPostPublic,
  mayDeletePublic,
  mayEditPublic,
  mustPostPublic,
} from "../../src/model/deck/public-comment/access.ts";
import { threadPublic } from "../../src/model/deck/public-comment/view.ts";
import {
  accessOf,
  isOpen,
  narrowing,
  readerVariant,
  serving,
} from "../../src/model/deck/serving/access-file.ts";
import {
  accessKey,
  deckIdFromHost,
  deckOrigin,
  deckPrefix,
  versionKey,
  versionsPrefix,
} from "../../src/model/deck/serving/origin.ts";
import { signServeToken, verifyServeToken } from "../../src/model/deck/serving/serve-token.ts";
import { DeckAccess } from "../../src/model/deck/serving/type.ts";
import {
  briefOf,
  briefOfRow,
  coverOf,
  keysBelow,
  minutesOf,
  pictureFile,
  slidePicture,
  versionOf,
} from "../../src/model/deck/version/version.ts";
import { slideMapOf as map } from "./slide-map.ts";

const owner = { id: "u1", handle: "hajimism", name: "Hajime" };
const other = { id: "u2", handle: "sato", name: "Sato" };
const KEY = "0123456789abcdefghijklmnop";

describe("access", () => {
  const deck = (
    visibility: DeckRules["visibility"],
    comments: DeckRules["comments"] = "signed-in",
  ): OpeningRules => ({
    ownerId: "u1",
    visibility,
    comments,
    linkKey: KEY,
  });

  it("keeps a team deck to its owner and the team's side of its grants", () => {
    expect(canView(deck("team"), owner, null, null, null)).toBe(true);
    expect(canView(deck("team"), other, "view", "team", null)).toBe(true);
    expect(canView(deck("team"), other, "comment", "guest", null)).toBe(false);
    expect(canView(deck("team"), other, null, null, null)).toBe(false);
    expect(canView(deck("team"), null, null, null, null)).toBe(false);
  });

  it("keeps a private deck to its owner and grants, on either side", () => {
    expect(canView(deck("private"), owner, null, null, null)).toBe(true);
    expect(canView(deck("private"), other, null, null, null)).toBe(false);
    expect(canView(deck("private"), null, null, null, null)).toBe(false);
    expect(canView(deck("private"), other, "view", "guest", null)).toBe(true);
    expect(canView(deck("private"), other, "view", "team", null)).toBe(true);
    expect(canComment(deck("private"), other, "view")).toBe(false);
    expect(canComment(deck("private"), other, "comment")).toBe(true);
  });

  it("lets the owner and those granted comment write review threads, whatever the policy", () => {
    expect(canView(deck("public"), other, null, null, null)).toBe(true);
    expect(canComment(deck("link", "signed-in"), null, null)).toBe(false);
    expect(canComment(deck("link", "signed-in"), other, null)).toBe(false);
    expect(canComment(deck("public", "off"), other, "comment")).toBe(true);
    expect(canComment(deck("public", "off"), owner, null)).toBe(true);
  });

  it("opens a link deck to anyone holding its key, and to its grants without it", () => {
    expect(canView(deck("link"), null, null, null, KEY)).toBe(true);
    expect(canView(deck("link"), other, null, null, KEY)).toBe(true);
    expect(canView(deck("link"), null, null, null, null)).toBe(false);
    expect(canView(deck("link"), null, null, null, `${KEY.slice(1)}x`)).toBe(false);
    expect(canView(deck("link"), null, null, null, KEY.slice(1))).toBe(false);
    expect(canView({ ...deck("link"), linkKey: null }, null, null, null, "")).toBe(false);
    expect(canView(deck("link"), owner, null, null, null)).toBe(true);
    expect(canView(deck("link"), other, "view", "guest", null)).toBe(true);
  });

  it("opens no other visibility by the key a deck kept from being link", () => {
    expect(canView(deck("private"), null, null, null, KEY)).toBe(false);
    expect(canView(deck("team"), other, "view", "guest", KEY)).toBe(false);
    expect(standingOn(deck("private"), other, [], KEY).opens).toBe(false);
  });

  it("lets a signed-in account like a talk anyone may open, once", () => {
    expect(canLike(deck("public"), other)).toBe(true);
    expect(canLike(deck("link"), owner)).toBe(true);
    expect(canLike(deck("link"), null)).toBe(false);
    expect(canLike(deck("private"), owner)).toBe(false);
    expect(canLike(deck("team"), owner)).toBe(false);
  });

  it("puts the owner on the team's side, a grantee where the grant says, and anyone else with the guests", () => {
    expect(sideOf(deck("private"), owner, null)).toBe("team");
    expect(sideOf(deck("private"), other, "team")).toBe("team");
    expect(sideOf(deck("private"), other, "guest")).toBe("guest");
    expect(sideOf(deck("public"), other, null)).toBe("guest");
    expect(sideOf(deck("public"), null, null)).toBe("guest");
  });

  it("sums up a person's grants as whether the deck opens, their role, and their side", () => {
    expect(standingOn(deck("team"), owner, [], null)).toEqual({
      opens: true,
      role: null,
      side: "team",
    });
    expect(
      standingOn(
        deck("team"),
        other,
        [
          { role: "view", side: "guest" },
          { role: "comment", side: "team" },
        ],
        null,
      ),
    ).toEqual({ opens: true, role: "comment", side: "team" });
    expect(standingOn(deck("team"), other, [{ role: "comment", side: "guest" }], null)).toEqual({
      opens: false,
      role: "comment",
      side: "guest",
    });
    expect(standingOn(deck("private"), other, [{ role: "view", side: "guest" }], null)).toEqual({
      opens: true,
      role: "view",
      side: "guest",
    });
    expect(standingOn(deck("public"), null, [], null)).toEqual({
      opens: true,
      role: null,
      side: "guest",
    });
    expect(standingOn(deck("private"), null, [], null).opens).toBe(false);
    expect(standingOn(deck("link"), null, [], KEY)).toEqual({
      opens: true,
      role: null,
      side: "guest",
    });
    expect(standingOn(deck("link"), null, [], null).opens).toBe(false);
  });

  it("lets only the owner manage", () => {
    expect(canManage(deck("public"), owner)).toBe(true);
    expect(canManage(deck("public"), other)).toBe(false);
    expect(canManage(deck("public"), null)).toBe(false);
  });

  it("lets the owner delete a deck, and an operator anyone's", () => {
    expect(canDelete(deck("team"), owner, false)).toBe(true);
    expect(canDelete(deck("public"), other, false)).toBe(false);
    expect(canDelete(deck("team"), other, true)).toBe(true);
    expect(canDelete(deck("public"), null, false)).toBe(false);
  });
});

describe("slideChanges", () => {
  it("compares a renamed slide with itself under its old name", () => {
    const before = { map: map([["intro", ["one"]]]), shots: { intro: "1" } };
    const after = { map: map([["opening", ["one"]]]), shots: { opening: "1" } };
    for (const slide of after.map.slides) {
      slide.title = "intro";
      slide.steps = [{ step: "0", title: "intro" }];
    }
    expect(slideChanges(before, after, [{ from: "intro", to: "opening" }])).toEqual([]);
  });

  it("lists slides added, changed and removed, picture changes included", () => {
    const before = {
      map: map([
        ["a", ["one"]],
        ["b", ["two"]],
        ["c", ["three"]],
      ]),
      shots: { a: "1", b: "2" },
    };
    const after = {
      map: map([
        ["a", ["one"]],
        ["b", ["two"]],
        ["d", ["four"]],
      ]),
      shots: { a: "1", b: "9" },
    };
    expect(slideChanges(before, after)).toEqual([
      { slug: "b", change: "changed" },
      { slug: "d", change: "added" },
      { slug: "c", change: "removed" },
    ]);
    expect(slideChanges(null, after)).toEqual([]);
  });
});

describe("serve tokens", () => {
  it("round-trips, and refuses tampering and expiry", async () => {
    const claims = { deck: "d_abcdefghij", n: 3, variant: "full" as const, exp: 2000 };
    const token = await signServeToken("s", claims);
    expect(await verifyServeToken("s", token, 1000)).toEqual(claims);
    expect(await verifyServeToken("s", token, 2000)).toBeNull();
    expect(await verifyServeToken("t", token, 1000)).toBeNull();
    const [payload, signature] = token.split(".");
    const other = await signServeToken("s", { ...claims, n: 4 });
    expect(await verifyServeToken("s", `${other.split(".")[0]}.${signature}`, 1000)).toBeNull();
    expect(await verifyServeToken("s", `${payload}`, 1000)).toBeNull();
    expect(await verifyServeToken("s", "not a token", 1000)).toBeNull();
  });
});

describe("deck origins and IDs", () => {
  it("puts each deck on a host of its own and reads it back", () => {
    const id = newDeckId();
    expect(DeckId.safeParse(id).success).toBe(true);
    const origin = deckOrigin("https://d-{id}.dekusercontent.com", id);
    expect(deckIdFromHost(new URL(origin).host)).toBe(id);
    expect(deckIdFromHost("dek.pub")).toBeNull();
    expect(deckIdFromHost("d-x.dekusercontent.com")).toBeNull();
  });

  it("draws every character of an ID as often as every other", () => {
    // Each byte once, in order: 252 to 255 must be drawn again, the rest give each character 7 times.
    let next = 0;
    const draw = vi.spyOn(crypto, "getRandomValues").mockImplementation((array) => {
      const bytes = new Uint8Array(array.buffer, array.byteOffset, array.byteLength);
      for (let i = 0; i < bytes.length; i++) {
        bytes[i] = next++ % 256;
      }
      return array;
    });
    try {
      const ids = Array.from({ length: 16 }, () => newDeckId().slice(2)).join("");
      const counts = new Map<string, number>();
      for (const char of ids.slice(0, 252)) {
        counts.set(char, (counts.get(char) ?? 0) + 1);
      }
      expect(counts.size).toBe(36);
      expect(new Set(counts.values())).toEqual(new Set([7]));
      expect(ids.slice(252, 256)).toBe("0000");
    } finally {
      draw.mockRestore();
    }
  });
});

describe("embed messages", () => {
  it("reads a ready message and drops what is not a string", () => {
    const ready = readDeckMessage({
      type: "dek:ready",
      protocol: 1,
      deck: "why-dek",
      size: { width: 1280, height: 720 },
      slides: [{ slug: "cover", steps: ["0", 1] }],
      current: { slug: "cover", step: "0", index: 0 },
    });
    expect(ready).toMatchObject({ type: "dek:ready", slides: [{ slug: "cover", steps: ["0"] }] });
  });

  it("refuses messages with missing or wrong fields", () => {
    expect(readDeckMessage({ type: "dek:moved", slug: "a", step: "0" })).toBeNull();
    expect(
      readDeckMessage({ type: "dek:picked", slug: "a", step: "0", target: { kind: "x" } }),
    ).toBeNull();
    expect(readDeckMessage({ type: "other" })).toBeNull();
    expect(readDeckMessage("dek:ready")).toBeNull();
  });

  it("reads the c key a deck passes on, and no other", () => {
    expect(readDeckMessage({ type: "dek:key", key: "c" })).toEqual({ type: "dek:key", key: "c" });
    expect(readDeckMessage({ type: "dek:key", key: "x" })).toBeNull();
    expect(readDeckMessage({ type: "dek:key" })).toBeNull();
  });

  it("places a box as fractions of the slide", () => {
    expect(
      boxToPercent({ x: 640, y: 180, width: 128, height: 72 }, { width: 1280, height: 720 }),
    ).toEqual({
      x: 50,
      y: 25,
      width: 10,
      height: 10,
    });
  });

  it("points the iframe at a slide by its fragment only", () => {
    expect(withSlide("http://d-x.localhost/v/1/?t=abc", "intro")).toBe(
      "http://d-x.localhost/v/1/?t=abc#intro",
    );
    expect(withSlide("http://d-x.localhost/v/1/#old", "new")).toBe("http://d-x.localhost/v/1/#new");
  });
});

describe("a talk's length", () => {
  it("is the minutes the frontmatter's duration gives, or none", () => {
    expect(minutesOf("12m")).toBe(12);
    expect(minutesOf(undefined)).toBeNull();
  });
});

describe("the slide being read", () => {
  const headings = [
    { slug: "cover", top: -900 },
    { slug: "plan", top: -40 },
    { slug: "end", top: 600 },
  ];

  it("is the last heading at or above the reading line", () => {
    expect(readingSlug(headings, 200)).toBe("plan");
    expect(readingSlug(headings, 600)).toBe("end");
  });

  it("is none while the article is still below the line", () => {
    expect(readingSlug([{ slug: "cover", top: 400 }], 200)).toBeNull();
    expect(readingSlug([], 200)).toBeNull();
  });
});

describe("the version and the script, by who asks", () => {
  const deck = {
    ownerId: "u1",
    visibility: "public" as const,
    comments: "signed-in" as const,
    scriptPublic: false,
    currentVersion: 2,
  };

  it("tells the current version from one gone before it and one the deck never had", () => {
    expect(versionStanding(deck, 2)).toBe("current");
    expect(versionStanding(deck, 1)).toBe("gone");
    expect(versionStanding(deck, 3)).toBe("unknown");
    expect(versionStanding(deck, 0)).toBe("unknown");
    expect(versionStanding(deck, 1.5)).toBe("unknown");
    expect(versionStanding(deck, Number.NaN)).toBe("unknown");
    expect(versionStanding({ currentVersion: null }, 1)).toBe("unknown");
  });

  it("shows the script to anyone once it is public, else to its owner", () => {
    expect(canSeeScript(deck, owner)).toBe(true);
    expect(canSeeScript(deck, other)).toBe(false);
    expect(canSeeScript({ ...deck, scriptPublic: true }, null)).toBe(true);
  });
});

describe("serving without a token", () => {
  const deck = {
    visibility: "public" as const,
    scriptPublic: true,
    embed: false,
    currentVersion: 2,
  };

  it("opens a public deck's current version only", () => {
    const access = accessOf(deck);
    expect(access).toEqual({ visibility: "public", scriptPublic: true, embed: false, current: 2 });
    expect(isOpen(access, 2)).toBe(true);
    expect(isOpen(access, 1)).toBe(false);
    expect(isOpen(accessOf({ ...deck, visibility: "link" }), 2)).toBe(false);
  });

  it("gives readers what is said aloud when the script is public, else the bare slides", () => {
    expect(readerVariant(true)).toBe("public");
    expect(readerVariant(false)).toBe("bare");
  });

  it("reads an access file only in its shape", () => {
    expect(DeckAccess.safeParse(accessOf(deck)).success).toBe(true);
    expect(DeckAccess.safeParse({ ...accessOf(deck), visibility: "everyone" }).success).toBe(false);
    expect(DeckAccess.safeParse({ visibility: "public" }).success).toBe(false);
  });
});

describe("narrowing the access file before a change", () => {
  const open = { visibility: "public" as const, scriptPublic: true, embed: true, current: 2 };

  it("closes first whatever the change closes", () => {
    expect(narrowing(open, { ...open, visibility: "private" })).toEqual({
      ...open,
      visibility: "private",
    });
    expect(narrowing(open, { ...open, scriptPublic: false })).toEqual({
      ...open,
      scriptPublic: false,
    });
    expect(narrowing(open, { ...open, embed: false })).toEqual({ ...open, embed: false });
  });

  it("opens nothing early in a change that closes one thing and opens another", () => {
    const before = { ...open, embed: false };
    const after = { ...open, scriptPublic: false, embed: true };
    expect(narrowing(before, after)).toEqual({ ...open, scriptPublic: false, embed: false });
  });

  it("writes nothing first for a change that only opens, or changes nothing", () => {
    const closed = { visibility: "team" as const, scriptPublic: false, embed: false, current: 2 };
    expect(narrowing(closed, open)).toBeNull();
    expect(narrowing(open, open)).toBeNull();
    expect(narrowing(closed, { ...closed, visibility: "link" })).toBeNull();
  });

  /** Whether `a` hands out no more than `b`: no build `b` keeps back, no script, no framing. */
  function noWider(a: ReturnType<typeof serving>, b: ReturnType<typeof serving>): boolean {
    if (a.status !== 200) {
      return true;
    }
    return (
      b.status === 200 &&
      (a.variant === "bare" || a.variant === b.variant) &&
      (!a.embeddable || b.embeddable)
    );
  }

  it("serves nothing in between that the old file or the new one would keep back", () => {
    const states = [
      open,
      { ...open, visibility: "link" as const },
      { ...open, scriptPublic: false },
      { ...open, embed: false },
      { ...open, visibility: "private" as const, embed: false },
    ];
    for (const before of states) {
      for (const after of states) {
        const between = serving("d_x", narrowing(before, after) ?? before, 2, null);
        for (const end of [before, after]) {
          expect(noWider(between, serving("d_x", end, 2, null))).toBe(true);
        }
      }
    }
  });
});

describe("what the serve Worker hands out", () => {
  const access = { visibility: "public" as const, scriptPublic: false, embed: true, current: 2 };
  const claims = { deck: "d_x", n: 2, variant: "full" as const, exp: 0 };

  it("hands out nothing of a deck with no access file, token or not", () => {
    expect(serving("d_x", null, 2, null)).toEqual({ status: 404 });
    expect(serving("d_x", null, 2, claims)).toEqual({ status: 404 });
  });

  it("serves a public deck's current version to anyone, and lets any page frame it if it says so", () => {
    expect(serving("d_x", access, 2, null)).toEqual({
      status: 200,
      variant: "bare",
      open: true,
      embeddable: true,
    });
    expect(serving("d_x", { ...access, embed: false }, 2, null)).toMatchObject({
      embeddable: false,
    });
  });

  it("serves no other version, and no deck that is not public, without a token", () => {
    expect(serving("d_x", access, 1, null)).toEqual({ status: 404 });
    for (const visibility of ["link", "team", "private"] as const) {
      expect(serving("d_x", { ...access, visibility }, 2, null)).toEqual({ status: 404 });
    }
    expect(serving("d_x", { ...access, current: null }, 2, null)).toEqual({ status: 404 });
  });

  it("serves the build a token was signed for, to be framed by the app alone", () => {
    expect(serving("d_x", { ...access, visibility: "private" }, 2, claims)).toEqual({
      status: 200,
      variant: "full",
      open: false,
      embeddable: false,
    });
    expect(serving("d_x", access, 1, { ...claims, n: 1 })).toMatchObject({ status: 200 });
  });

  it("refuses a token that did not verify, or was signed for another deck or version", () => {
    expect(serving("d_x", access, 2, "invalid")).toEqual({ status: 403 });
    expect(serving("d_x", access, 2, { ...claims, deck: "d_y" })).toEqual({ status: 403 });
    expect(serving("d_x", access, 2, { ...claims, n: 1 })).toEqual({ status: 403 });
  });
});

describe("talk paths", () => {
  it("puts a talk under its owner's profile", () => {
    expect(talkPath("hajimism", "intro")).toBe("/@hajimism/intro");
  });

  it("shares a link talk at its path with its key, and any other at its path alone", () => {
    const talk = { slug: "intro", visibility: "link" as const, linkKey: KEY };
    expect(talkHref("hajimism", talk)).toBe(`/@hajimism/intro?key=${KEY}`);
    expect(talkHref("hajimism", { ...talk, visibility: "public" })).toBe("/@hajimism/intro");
    expect(talkHref("hajimism", { ...talk, visibility: "private" })).toBe("/@hajimism/intro");
    expect(talkHref("hajimism", { ...talk, linkKey: null })).toBe("/@hajimism/intro");
  });

  it("puts a key on a path, after any query it has", () => {
    expect(keyed("/i/d_1/2/cover", KEY)).toBe(`/i/d_1/2/cover?key=${KEY}`);
    expect(keyed("/api/decks/d_1/comments?status=all", KEY)).toBe(
      `/api/decks/d_1/comments?status=all&key=${KEY}`,
    );
    expect(keyed("/i/d_1/2/cover", null)).toBe("/i/d_1/2/cover");
  });

  it("puts a link talk's key into the address it was opened at, keeping the rest", () => {
    expect(withLinkKey("https://dek.pub/@hajimism/intro#s-2", KEY)).toBe(
      `https://dek.pub/@hajimism/intro?key=${KEY}#s-2`,
    );
    expect(withLinkKey("https://dek.pub/@hajimism/intro?lang=ja&key=old#c_1", KEY)).toBe(
      `https://dek.pub/@hajimism/intro?lang=ja&key=${KEY}#c_1`,
    );
    expect(withLinkKey(`https://dek.pub/@hajimism/intro?key=${KEY}`, KEY)).toBe(
      `https://dek.pub/@hajimism/intro?key=${KEY}`,
    );
    expect(withLinkKey("https://dek.pub/@hajimism/intro#s-2", null)).toBe(
      "https://dek.pub/@hajimism/intro#s-2",
    );
  });

  it("reads a talk named as @handle/slug, and nothing else", () => {
    expect(talkNamed(" @hajimism/intro ")).toEqual({ segment: "@hajimism", slug: "intro" });
    expect(talkNamed("hajimism/intro")).toBeNull();
    expect(talkNamed("@hajimism/Intro")).toBeNull();
    expect(talkNamed("@hajimism/intro/more")).toBeNull();
  });
});

describe("sitemapOf", () => {
  const talks = [
    { handle: "ann", slug: "new", updatedAt: "2026-11-02T09:00:00.000Z" },
    { handle: "bob", slug: "only", updatedAt: "2026-10-01T09:00:00.000Z" },
    { handle: "ann", slug: "old", updatedAt: "2026-09-01T09:00:00.000Z" },
  ];
  const urls = (xml: string) => [...xml.matchAll(/<loc>([^<]*)<\/loc>/g)].map((match) => match[1]);

  it("lists the landing and About pages in each language, each with both and x-default", () => {
    const xml = sitemapOf("https://dek.pub", []);
    expect(urls(xml)).toEqual([
      "https://dek.pub/",
      "https://dek.pub/?lang=en",
      "https://dek.pub/about",
      "https://dek.pub/about?lang=en",
    ]);
    const about = xml
      .split("<url>")
      .find((entry) => entry.includes("<loc>https://dek.pub/about?lang=en<"));
    expect(about).toContain(
      '<xhtml:link rel="alternate" hreflang="ja" href="https://dek.pub/about" />',
    );
    expect(about).toContain(
      '<xhtml:link rel="alternate" hreflang="en" href="https://dek.pub/about?lang=en" />',
    );
    expect(about).toContain(
      '<xhtml:link rel="alternate" hreflang="x-default" href="https://dek.pub/about" />',
    );
    expect(xml).toMatch(/^<\?xml version="1\.0" encoding="UTF-8"\?>\n<urlset /);
  });

  it("lists each talk, and each profile once, dated by its newest talk", () => {
    const xml = sitemapOf("https://dek.pub", talks);
    expect(urls(xml).slice(4)).toEqual([
      "https://dek.pub/@ann/new",
      "https://dek.pub/@bob/only",
      "https://dek.pub/@ann/old",
      "https://dek.pub/@ann",
      "https://dek.pub/@bob",
    ]);
    expect(xml).toContain(
      "<loc>https://dek.pub/@ann/old</loc>\n    <lastmod>2026-09-01T09:00:00.000Z</lastmod>",
    );
    expect(xml).toContain(
      "<loc>https://dek.pub/@ann</loc>\n    <lastmod>2026-11-02T09:00:00.000Z</lastmod>",
    );
  });

  it("stops at the bound, keeping the newest talks and the profiles they need", () => {
    expect(urls(sitemapOf("https://dek.pub", talks, 7)).slice(4)).toEqual([
      "https://dek.pub/@ann/new",
      "https://dek.pub/@ann",
    ]);
  });
});

describe("grants", () => {
  it("names a person by handle, with or without @, or by email address", () => {
    expect(granteeOf("@Sato")).toEqual({ handle: "sato" });
    expect(granteeOf("sato")).toEqual({ handle: "sato" });
    expect(granteeOf("Sato@Example.com")).toEqual({ email: "sato@example.com" });
    expect(granteeOf("not a name")).toBeNull();
  });

  it("counts the grant that allows more", () => {
    expect(strongestRole(["view", "comment"])).toBe("comment");
    expect(strongestRole(["view"])).toBe("view");
    expect(strongestRole([])).toBeNull();
    const rows = [
      { id: "a", userId: "u1", email: null },
      { id: "b", userId: null, email: "hajime@example.com" },
      { id: "c", userId: "u2", email: "sato@example.com" },
    ];
    const hajime = { id: "u1", email: "Hajime@Example.com", emailVerified: true };
    expect(grantsNaming(rows, hajime).map((row) => row.id)).toEqual(["a", "b"]);
    expect(grantsNaming(rows, { ...hajime, emailVerified: false }).map((row) => row.id)).toEqual([
      "a",
    ]);
    expect(grantsNaming(rows, { id: "u9", email: "", emailVerified: false })).toEqual([]);
  });

  it("counts the side that sees more", () => {
    expect(widestSide(["guest", "team"])).toBe("team");
    expect(widestSide(["guest"])).toBe("guest");
    expect(widestSide([])).toBeNull();
  });
});

describe("the limit on invitations", () => {
  const now = new Date("2026-11-15T12:00:00.000Z");
  const ago = (ms: number) => new Date(now.getTime() - ms).toISOString();
  const hour = 60 * 60 * 1000;

  it("counts the invitations of the last 24 hours, written as the tables write times", () => {
    expect(INVITATION_WINDOW_MS).toBe(24 * hour);
    expect(invitationWindowStart(now)).toBe("2026-11-14T12:00:00.000Z");
  });

  it("leaves room while fewer than the limit fall in the window", () => {
    const sent = Array.from({ length: INVITATIONS_PER_WINDOW - 1 }, (_, i) => ago(i * hour));
    expect(invitationsFreeAt(sent, now)).toBeNull();
    expect(invitationsFreeAt([], now)).toBeNull();
  });

  it("frees the next one when the oldest that still counts leaves the window", () => {
    const sent = Array.from({ length: INVITATIONS_PER_WINDOW }, (_, i) => ago(i * 60_000));
    const oldest = INVITATIONS_PER_WINDOW - 1;
    expect(invitationsFreeAt(sent, now)?.toISOString()).toBe(
      new Date(now.getTime() - oldest * 60_000 + INVITATION_WINDOW_MS).toISOString(),
    );
  });

  it("does not count an invitation older than the window", () => {
    const sent = [
      ago(25 * hour),
      ...Array.from({ length: INVITATIONS_PER_WINDOW - 1 }, (_, i) => ago(i * hour)),
    ];
    expect(invitationsFreeAt(sent, now)).toBeNull();
  });

  it("waits for as many to leave as went over, when more than the limit were sent at once", () => {
    const sent = Array.from({ length: INVITATIONS_PER_WINDOW + 2 }, (_, i) => ago(i * hour));
    // Of 22 in the window, the 3 oldest must leave; the third oldest was sent 19 hours ago.
    expect(invitationsFreeAt(sent, now)?.toISOString()).toBe(
      new Date(now.getTime() - 19 * hour + INVITATION_WINDOW_MS).toISOString(),
    );
  });

  it("writes a time to the minute in UTC, rounded up so that it is never too early", () => {
    expect(utcMinute(new Date("2026-11-15T09:12:00.000Z"))).toBe("2026-11-15 09:12 UTC");
    expect(utcMinute(new Date("2026-11-15T09:12:00.001Z"))).toBe("2026-11-15 09:13 UTC");
    expect(utcMinute(new Date("2026-11-15T23:59:30.000Z"))).toBe("2026-11-16 00:00 UTC");
  });
});

describe("version pictures", () => {
  const version = (files: Record<string, string>, shots: Record<string, string>) =>
    versionOf({
      deckId: "d_x",
      n: 4,
      dekVersion: "1.0.0",
      slideMap: JSON.stringify(
        map([
          ["intro", []],
          ["end", []],
        ]),
      ),
      lintErrors: 0,
      lintWarnings: 0,
      bytes: 1,
      message: null,
      files: JSON.stringify(files),
      shots: JSON.stringify(shots),
      changed: JSON.stringify(["intro"]),
      createdAt: "2026-11-01T00:00:00.000Z",
    });

  it("reads each JSON column back in its shape", () => {
    const read = version({ full: "a" }, { end: "b" });
    expect(read.slideMap.slides.map((slide) => slide.slug)).toEqual(["intro", "end"]);
    expect(read.changed).toEqual(["intro"]);
  });

  it("stands the cover for the version, else the first slide that has a picture", () => {
    const cover = (files: Record<string, string>, shots: Record<string, string>) =>
      coverOf("d_x", briefOf(version(files, shots)));
    expect(cover({ cover: "c" }, { intro: "a" })).toBe("/i/d_x/4/cover");
    expect(cover({}, { end: "b" })).toBe("/i/d_x/4/s-end");
    expect(cover({}, { intro: "a", end: "b" })).toBe("/i/d_x/4/s-intro");
    expect(cover({}, {})).toBeNull();
  });

  it("reads a list's few columns into what a whole version gives", () => {
    const whole = version({ cover: "c" }, { end: "b" });
    const read = briefOfRow({
      n: 4,
      slides: 2,
      files: JSON.stringify(whole.files),
      shots: JSON.stringify(whole.shots),
      slugs: JSON.stringify(["intro", "end"]),
    });
    expect(read).toEqual(briefOf(whole));
  });

  it("finds the file a picture's name stands for", () => {
    expect(pictureFile("cover")).toBe("cover.png");
    expect(pictureFile(slidePicture("d_x", 4, "intro").split("/").at(-1) ?? "")).toBe(
      "shots/intro.png",
    );
    expect(pictureFile("full")).toBeNull();
  });
});

describe("deleting older versions", () => {
  const prefix = versionsPrefix("d_x");
  const key = (n: number | string, file = "full.html") => `${prefix}${n}/${file}`;

  it("takes every file of a version below n, and of an upload never recorded", () => {
    const keys = [key(1), key(1, "shots/intro.png"), key(2), key(3), key(10), key(12)];
    expect(keysBelow(prefix, keys, 10)).toEqual([
      key(1),
      key(1, "shots/intro.png"),
      key(2),
      key(3),
    ]);
  });

  it("never takes version n itself, or one above it, which another publish may be writing", () => {
    expect(keysBelow(prefix, [key(4), key(5), key(40)], 4)).toEqual([]);
  });

  it("leaves a key whose version is not a whole number", () => {
    expect(keysBelow(prefix, [key("x"), key("1.5"), key(""), `${prefix}`], 9)).toEqual([]);
  });
});

describe("publishing", () => {
  const rename = (from: string, to: string, at = "2026-11-01T00:00:00Z") => ({ from, to, at });

  it("keeps each new rename once", () => {
    expect(
      newRenames([rename("a", "b"), rename("a", "b"), rename("b", "c")], [rename("b", "c")]),
    ).toEqual([rename("a", "b")]);
  });

  it("refuses a form with no manifest, or one that is not JSON", () => {
    expect(() => readManifest("{")).toThrow("not JSON");
    expect(() => readManifest(undefined)).toThrow("no manifest");
  });

  it("refuses an older or newer manifest protocol before checking the rest of the schema", () => {
    expect(() =>
      readManifest(JSON.stringify({ protocol: PROTOCOL_MIN_VERSION - 1, legacy: true })),
    ).toThrow(`at least protocol ${PROTOCOL_MIN_VERSION}`);
    expect(() =>
      readManifest(JSON.stringify({ protocol: PROTOCOL_VERSION + 1, future: true })),
    ).toThrow(`protocol ${PROTOCOL_VERSION}, not ${PROTOCOL_VERSION + 1}`);
  });

  it("refuses a title, a description or a message longer than a page can show", () => {
    const manifest = {
      protocol: PROTOCOL_VERSION,
      dekVersion: "0.9.0",
      deck: "why-dek",
      title: "Why dek",
      base: null,
      slideMap: { deck: "why-dek", out: "why-dek.html", slides: [] },
      lint: { errors: 0, warnings: 0 },
      renames: [],
      files: {},
      shots: {},
    };
    const read = (extra: object) => () => readManifest(JSON.stringify({ ...manifest, ...extra }));
    expect(read({ title: "x".repeat(500), description: "x".repeat(2000) })).not.toThrow();
    expect(read({ message: "x".repeat(2000) })).not.toThrow();
    expect(read({ title: "x".repeat(501) })).toThrow("title: ");
    expect(read({ description: "x".repeat(2001) })).toThrow("description: ");
    expect(read({ message: "x".repeat(2001) })).toThrow("message: ");
    expect(CreateDeckRequest.safeParse({ slug: "why-dek", title: "x".repeat(501) }).success).toBe(
      false,
    );
  });
});

describe("invitationMail", () => {
  const base = {
    to: "sato@example.com",
    inviter: "Hajime",
    title: "Why dek",
    url: "https://dek.pub/@hajimism/why-dek",
  };

  it("says who shared which talk, and what the grant lets them do", () => {
    const mail = invitationMail({ ...base, role: "comment", byEmail: false });
    expect(mail.to).toBe("sato@example.com");
    expect(mail.subject).toBe("Hajime shared “Why dek” with you");
    expect(mail.text).toContain("to read and comment on");
    expect(mail.text).toContain(base.url);
    expect(invitationMail({ ...base, role: "view", byEmail: false }).text).toContain("to read.");
  });

  it("tells an address with no account yet to sign in with it", () => {
    const mail = invitationMail({ ...base, role: "view", byEmail: true });
    expect(mail.text).toContain("sign in with sato@example.com");
    expect(invitationMail({ ...base, role: "view", byEmail: false }).text).not.toContain(
      "sign in with",
    );
  });
});

describe("link keys", () => {
  it("are 26 of the ID alphabet's characters, over 128 bits, and never the same twice", () => {
    const keys = Array.from({ length: 32 }, newLinkKey);
    expect(keys.every((key) => /^[0-9a-z]{26}$/.test(key))).toBe(true);
    expect(26 * Math.log2(36)).toBeGreaterThan(128);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("match only the very key, and never when the deck has none", () => {
    expect(sameKey(KEY, KEY)).toBe(true);
    expect(sameKey(KEY, `${KEY.slice(0, -1)}q`)).toBe(false);
    expect(sameKey(KEY, `${KEY}0`)).toBe(false);
    expect(sameKey(KEY, null)).toBe(false);
    expect(sameKey(KEY, undefined)).toBe(false);
    expect(sameKey(null, "")).toBe(false);
    expect(sameKey("", "")).toBe(false);
  });

  it("are made the first time a deck becomes link, kept after, and replaced when asked", () => {
    const made = sharePatch({ linkKey: null }, { visibility: "link" });
    expect(made.visibility).toBe("link");
    expect(made.firstLinkKey).toMatch(/^[0-9a-z]{26}$/);
    expect(made.linkKey).toBeUndefined();
    expect(sharePatch({ linkKey: KEY }, { visibility: "link" })).toEqual({ visibility: "link" });
    expect(sharePatch({ linkKey: null }, { visibility: "private" })).toEqual({
      visibility: "private",
    });
    expect(sharePatch({ linkKey: KEY }, { scriptPublic: true })).toEqual({ scriptPublic: true });
    const renewed = sharePatch({ linkKey: KEY }, { newLink: true });
    expect(Object.keys(renewed)).toEqual(["linkKey"]);
    expect(renewed.linkKey).toMatch(/^[0-9a-z]{26}$/);
    expect(renewed.linkKey).not.toBe(KEY);
  });
});

describe("public comments", () => {
  const open = { ownerId: "u1", visibility: "link" as const, comments: "signed-in" as const };
  const mine = { authorId: "u2" };

  it("are on a talk that opens without a grant, and not on a private one", () => {
    expect(opensWithoutGrant(open)).toBe(true);
    expect(opensWithoutGrant({ ...open, visibility: "public" })).toBe(true);
    expect(opensWithoutGrant({ ...open, visibility: "private" })).toBe(false);
    expect(opensWithoutGrant({ ...open, visibility: "team" })).toBe(false);
  });

  it("may be posted as the policy says: by anyone signed in, or by no one", () => {
    expect(canPostPublic(open, { id: "u2" })).toBe(true);
    expect(canPostPublic({ ...open, visibility: "public" }, { id: "u2" })).toBe(true);
    expect(canPostPublic({ ...open, comments: "off" }, { id: "u1" })).toBe(false);
    expect(canPostPublic({ ...open, visibility: "private" }, { id: "u1" })).toBe(false);
  });

  it("refuse a poster with no_comments, asking someone signed out to sign in", () => {
    const refusal = (deck: DeckRules, person: { id: string } | null) => {
      try {
        mustPostPublic(deck, person);
      } catch (error) {
        return error;
      }
    };
    expect(refusal(open, { id: "u2" })).toBeUndefined();
    expect(refusal(open, null)).toMatchObject({
      status: 403,
      code: "no_comments",
      hint: "sign in to comment",
    });
    expect(refusal({ ...open, comments: "off" }, null)).toMatchObject({ hint: undefined });
    expect(refusal({ ...open, comments: "off" }, { id: "u2" })).toMatchObject({
      code: "no_comments",
      hint: undefined,
    });
  });

  it("are never posted by someone signed out, whatever the policy", () => {
    expect(canPostPublic(open, null)).toBe(false);
    expect(canPostPublic({ ...open, visibility: "public" }, null)).toBe(false);
    expect(canPostPublic({ ...open, comments: "off" }, null)).toBe(false);
  });

  it("are edited by their author alone, and deleted by their author or the deck's owner", () => {
    expect(mayEditPublic(mine, { id: "u2" })).toBe(true);
    expect(mayEditPublic(mine, { id: "u1" })).toBe(false);
    expect(mayEditPublic(mine, null)).toBe(false);
    expect(mayDeletePublic(open, mine, { id: "u2" })).toBe(true);
    expect(mayDeletePublic(open, mine, { id: "u1" })).toBe(true);
    expect(mayDeletePublic(open, mine, { id: "u3" })).toBe(false);
    expect(mayDeletePublic(open, mine, null)).toBe(false);
  });

  it("are listed oldest first, each with its replies under it", () => {
    const row = (id: string, parentId: string | null, createdAt: string) => ({
      id,
      parentId,
      createdAt,
    });
    const tree = threadPublic([
      row("p3", "p1", "2026-11-13T03:00:00Z"),
      row("p2", null, "2026-11-13T02:00:00Z"),
      row("p1", null, "2026-11-13T01:00:00Z"),
      row("p4", "p1", "2026-11-13T02:30:00Z"),
      row("p5", "gone", "2026-11-13T04:00:00Z"),
    ]);
    expect(tree.map((top) => [top.id, top.replies.map((reply) => reply.id)])).toEqual([
      ["p1", ["p4", "p3"]],
      ["p2", []],
    ]);
  });
});

describe("deleting a deck", () => {
  const tables = Object.values(schema).map((table) => {
    const config = getTableConfig(table as SQLiteTable);
    return { name: config.name, columns: config.columns.map((column) => column.name) };
  });

  it("takes every row that names the deck, or a thread of it, and no other", () => {
    const keyed = tables.flatMap(({ name, columns }) =>
      name === "decks"
        ? [{ table: name, column: "id" }]
        : columns.includes("deck_id")
          ? [{ table: name, column: "deck_id" }]
          : columns.includes("thread_id")
            ? [{ table: name, column: "thread_id" }]
            : [],
    );
    expect(DECK_ROWS.map(({ table, column }) => ({ table, column })).sort(byTable)).toEqual(
      keyed.sort(byTable),
    );
    expect(keyed.map(({ table }) => table)).not.toContain("profile_links");
  });

  it("takes the replies through their threads, while the threads are still there", () => {
    const replies = DECK_ROWS.findIndex((rows) => rows.table === "replies");
    expect(DECK_ROWS[replies]).toEqual({
      table: "replies",
      column: "thread_id",
      through: "threads",
    });
    expect(replies).toBeLessThan(DECK_ROWS.findIndex((rows) => rows.table === "threads"));
    expect(DECK_ROWS.at(-1)).toEqual({ table: "decks", column: "id" });
  });

  /**
   * A deck in two stores, as `deleteInOrder` deletes it: its rows, and the files the serve Worker
   * reads, among them the access file. `racing` writes the access file while the rows are deleted,
   * as a `syncAccess` that read the row just before does; `sweepFails` makes the files' sweep throw.
   */
  function storedDeck({ racing = false, sweepFails = false } = {}) {
    const stored = { rows: true, access: true, files: true };
    const steps = {
      removeAccess: vi.fn(async () => {
        stored.access = false;
      }),
      restoreAccess: vi.fn(async () => {
        stored.access = stored.rows;
      }),
      deleteRows: vi.fn(async () => {
        if (racing) {
          stored.access = true;
        }
        stored.rows = false;
      }),
      deleteFiles: vi.fn(async () => {
        if (sweepFails) {
          throw new Error("R2 is down");
        }
        stored.access = false;
        stored.files = false;
      }),
    };
    return { stored, steps };
  }

  it("takes the access file away before the rows go, and again after", async () => {
    const { stored, steps } = storedDeck({ racing: true, sweepFails: true });
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    await deleteInOrder("d_0123456789", steps);
    expect(stored).toEqual({ rows: false, access: false, files: true });
    expect(steps.removeAccess).toHaveBeenCalledTimes(2);
    expect(logged).toHaveBeenCalledTimes(1);
    expect(logged.mock.calls[0]?.[0]).toBe(
      "the files of the deleted deck d_0123456789 were not all deleted",
    );
    logged.mockRestore();
  });

  it("puts the access file back when the rows do not go", async () => {
    const { stored, steps } = storedDeck();
    steps.deleteRows.mockRejectedValueOnce(new Error("D1 is down"));
    await expect(deleteInOrder("d_0123456789", steps)).rejects.toThrow("D1 is down");
    expect(stored).toEqual({ rows: true, access: true, files: true });
    expect(steps.removeAccess).toHaveBeenCalledTimes(1);
    expect(steps.deleteFiles).not.toHaveBeenCalled();
  });

  it("still says the rows did not go when the access file cannot be put back either", async () => {
    const { stored, steps } = storedDeck();
    steps.deleteRows.mockRejectedValueOnce(new Error("D1 is down"));
    steps.restoreAccess.mockRejectedValueOnce(new Error("R2 is down"));
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(deleteInOrder("d_0123456789", steps)).rejects.toThrow("D1 is down");
    expect(stored).toEqual({ rows: true, access: false, files: true });
    expect(logged.mock.calls[0]?.[0]).toBe(
      "the access file of d_0123456789, which was not deleted, was not put back",
    );
    logged.mockRestore();
  });

  it("leaves the deck as it was when the access file cannot be taken away first", async () => {
    const { stored, steps } = storedDeck();
    steps.removeAccess.mockRejectedValueOnce(new Error("R2 is down"));
    await expect(deleteInOrder("d_0123456789", steps)).rejects.toThrow("R2 is down");
    expect(stored).toEqual({ rows: true, access: true, files: true });
    expect(steps.deleteRows).not.toHaveBeenCalled();
  });

  it("logs the access file left after the rows went on its own line, and still sweeps", async () => {
    const { stored, steps } = storedDeck({ racing: true });
    steps.removeAccess.mockImplementationOnce(async () => {
      stored.access = false;
    });
    steps.removeAccess.mockRejectedValueOnce(new Error("R2 is down"));
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    await deleteInOrder("d_0123456789", steps);
    expect(logged.mock.calls.map(([message]) => message)).toEqual([
      "the access file of the deleted deck d_0123456789 was not deleted",
    ]);
    expect(stored).toEqual({ rows: false, access: false, files: false });
    logged.mockRestore();
  });

  it("finds every file of the deck under its own prefix, the access file too, and no other's", () => {
    const id = "d_0123456789";
    for (const key of [
      accessKey(id),
      versionKey(id, 3, "public.html"),
      versionKey(id, 3, "cover.png"),
    ]) {
      expect(key.startsWith(deckPrefix(id))).toBe(true);
    }
    expect(accessKey("d_01234567890").startsWith(deckPrefix(id))).toBe(false);
  });
});

function byTable(a: { table: string }, b: { table: string }): number {
  return a.table.localeCompare(b.table);
}
