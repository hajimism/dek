// Publishing against D1 and R2: what an upload is refused for before anything of it is kept, what
// one that passes leaves behind, and how large a body the API reads.

import { decks, versions } from "@schema";
import { Hono } from "hono";
import { afterEach, describe, expect, it, vi } from "vitest";
import { db, eq } from "void/db";
import { z } from "zod";
import {
  MAX_MANIFEST_BYTES,
  MAX_VERSION_BYTES,
  PROTOCOL_VERSION,
  type VersionFile,
  type VersionManifest,
} from "../../../../src/pub/protocol.ts";
import { api, jsonBody, MAX_JSON_BYTES } from "../../src/common/http.server.ts";
import { publish } from "../../src/model/deck/feature/publish/publish.server.ts";
import { accessKey, versionKey, versionsPrefix } from "../../src/model/deck/serving/origin.ts";
import type { DeckAccess } from "../../src/model/deck/serving/type.ts";
import type { Deck } from "../../src/model/deck/type.ts";
import { slideMapOf } from "../unit/slide-map.ts";
import { env } from "./env.ts";
import { accountsOf, publishedDeck } from "./fixtures.ts";

type Bytes = Uint8Array<ArrayBuffer>;

const html = (body: string) => new TextEncoder().encode(`<!doctype html><title>${body}</title>`);
const png = (body: number) =>
  new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, body]);
const tar = (): Bytes => {
  const bytes = new Uint8Array(512);
  bytes.set(new TextEncoder().encode("ustar"), 257);
  return bytes;
};

async function sha256(bytes: Bytes): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** A version of two slides, made on version 1: its files, its pictures, and its manifest. */
async function upload() {
  const files: Partial<Record<VersionFile, Bytes>> = {
    full: html("full"),
    public: html("public"),
    bare: html("bare"),
    source: tar(),
    cover: png(0),
  };
  const shots: Record<string, Bytes> = { intro: png(1), end: png(2) };
  const hashes = async (parts: Record<string, Bytes>) =>
    Object.fromEntries(
      await Promise.all(
        Object.entries(parts).map(async ([name, bytes]) => [name, await sha256(bytes)]),
      ),
    );
  const manifest: VersionManifest = {
    protocol: PROTOCOL_VERSION,
    dekVersion: "0.9.0",
    deck: "Why_Dek",
    title: "Why dek, again",
    base: 1,
    slideMap: slideMapOf([
      ["intro", ["We start here."]],
      ["end", ["Thanks."]],
    ]),
    lint: { errors: 0, warnings: 0 },
    renames: [],
    files: await hashes(files as Record<string, Bytes>),
    shots: await hashes(shots),
  };
  return { files, shots, manifest };
}

type Upload = Awaited<ReturnType<typeof upload>>;

function formOf({ files, shots, manifest }: Upload): FormData {
  const form = new FormData();
  form.set("manifest", JSON.stringify(manifest));
  for (const [name, bytes] of Object.entries(files)) {
    form.set(name, new File([bytes], name));
  }
  for (const [slug, bytes] of Object.entries(shots)) {
    form.set(`shot:${slug}`, new File([bytes], `${slug}.png`));
  }
  return form;
}

/** POST `form` to `publish` for `deck`, as the route does, with the length it says it has. */
async function send(deck: Deck, form: FormData, length?: string | null): Promise<Response> {
  const app = new Hono();
  app.use(async (c, next) => {
    c.set("__voidAuth" as never, accountsOf() as never);
    await next();
  });
  app.post("/versions", (c) => api(() => publish(c, deck), c.req.raw));
  const encoded = new Response(form);
  const body = await encoded.arrayBuffer();
  const headers = new Headers({ "content-type": encoded.headers.get("content-type") ?? "" });
  if (length !== null) {
    headers.set("content-length", length ?? String(body.byteLength));
  }
  return app.request("/versions", { method: "POST", body, headers });
}

async function refused(response: Response): Promise<{ status: number; code: string }> {
  const body = await response.json<{ error: { code: string } }>();
  return { status: response.status, code: body.error.code };
}

async function stored(deckId: string): Promise<string[]> {
  const listed = await env.STORAGE.list({ prefix: versionsPrefix(deckId) });
  return listed.objects.map((object) => object.key).sort();
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("an upload refused", () => {
  it("is one that does not say how long it is, or says it is longer than a version may be", async () => {
    const deck = await publishedDeck();
    const form = formOf(await upload());
    expect(await refused(await send(deck, form, null))).toEqual({
      status: 411,
      code: "length_required",
    });
    expect(await refused(await send(deck, form, "0"))).toEqual({
      status: 411,
      code: "length_required",
    });
    const most = MAX_VERSION_BYTES + MAX_MANIFEST_BYTES + 1024 * 1024;
    expect(await refused(await send(deck, form, String(most + 1)))).toEqual({
      status: 413,
      code: "too_large",
    });
  });

  it("is one whose manifest is larger than the server reads", async () => {
    const deck = await publishedDeck();
    const sent = await upload();
    sent.manifest.slideMap = slideMapOf([["intro", ["x".repeat(MAX_MANIFEST_BYTES)]]]);
    expect(await refused(await send(deck, formOf(sent)))).toEqual({
      status: 413,
      code: "too_large",
    });
  });

  it("is one made on a version that is not the current one", async () => {
    const deck = await publishedDeck();
    const sent = await upload();
    sent.manifest.base = null;
    expect(await refused(await send(deck, formOf(sent)))).toEqual({
      status: 409,
      code: "stale_base",
    });
  });

  it("is one that leaves out a file its manifest names, or a build every version has", async () => {
    const deck = await publishedDeck();
    const sent = await upload();
    const form = formOf(sent);
    form.delete("bare");
    expect(await refused(await send(deck, form))).toEqual({ status: 422, code: "missing_file" });
    const { bare: _bare, ...files } = sent.manifest.files;
    expect(
      await refused(await send(deck, formOf({ ...sent, manifest: { ...sent.manifest, files } }))),
    ).toEqual({ status: 422, code: "missing_file" });
    const noShot = formOf(sent);
    noShot.delete("shot:end");
    expect(await refused(await send(deck, noShot))).toEqual({
      status: 422,
      code: "missing_file",
    });
  });

  it("is one with a picture of a slide the deck does not have", async () => {
    const deck = await publishedDeck();
    const sent = await upload();
    sent.manifest.shots = { ...sent.manifest.shots, nowhere: sent.manifest.shots.end ?? "" };
    expect(await refused(await send(deck, formOf(sent)))).toEqual({
      status: 422,
      code: "unknown_slide",
    });
  });

  it("is one with a file that is not what its name says", async () => {
    const deck = await publishedDeck();
    const sent = await upload();
    sent.files.source = html("not a tar");
    sent.manifest.files.source = await sha256(sent.files.source);
    expect(await refused(await send(deck, formOf(sent)))).toEqual({
      status: 415,
      code: "wrong_kind",
    });
    const picture = await upload();
    picture.shots.end = html("not a picture");
    picture.manifest.shots.end = await sha256(picture.shots.end);
    expect(await refused(await send(deck, formOf(picture)))).toEqual({
      status: 415,
      code: "wrong_kind",
    });
  });

  it("is one with a file that is not the one its manifest hashed", async () => {
    const deck = await publishedDeck();
    const sent = await upload();
    sent.files.full = html("changed on the way");
    expect(await refused(await send(deck, formOf(sent)))).toEqual({
      status: 422,
      code: "hash_mismatch",
    });
  });

  it("keeps nothing of it, and takes no version number", async () => {
    const deck = await publishedDeck();
    const sent = await upload();
    sent.files.full = html("changed on the way");
    await send(deck, formOf(sent));
    expect(await stored(deck.id)).toEqual([]);
    expect(await db.select().from(decks).where(eq(decks.id, deck.id)).get()).toMatchObject({
      currentVersion: 1,
      latestVersion: 1,
    });
  });
});

describe("an upload taken", () => {
  it("writes every file under the next number and makes it the version readers see", async () => {
    const deck = await publishedDeck({ visibility: "public" });
    const sent = await upload();

    const response = await send(deck, formOf(sent));

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ id: deck.id, n: 2, current: 2 });
    expect(await stored(deck.id)).toEqual(
      ["bare.html", "cover.png", "full.html", "public.html", "shots/end.png", "shots/intro.png"]
        .concat("source.tar")
        .map((name) => versionKey(deck.id, 2, name))
        .sort(),
    );
    expect(
      await db.select({ title: decks.title }).from(decks).where(eq(decks.id, deck.id)).get(),
    ).toEqual({ title: "Why dek, again" });
    const access = await (await env.STORAGE.get(accessKey(deck.id)))?.json<DeckAccess>();
    expect(access).toMatchObject({ current: 2 });
  });

  it("deletes its files and records nothing when one of them cannot be written", async () => {
    const deck = await publishedDeck();
    const put = env.STORAGE.put.bind(env.STORAGE);
    let calls = 0;
    vi.spyOn(env.STORAGE, "put").mockImplementation((...args: Parameters<R2Bucket["put"]>) => {
      calls += 1;
      return calls > 3 ? Promise.reject(new Error("R2 is down")) : put(...args);
    });
    const error = vi.spyOn(console, "error").mockImplementation(() => {});

    const response = await send(deck, formOf(await upload()));

    expect(response.status).toBe(500);
    expect(await stored(deck.id)).toEqual([]);
    expect(await db.select().from(versions).where(eq(versions.deckId, deck.id)).all()).toHaveLength(
      1,
    );
    error.mockRestore();
  });

  it("writes the access file once more when it could not be written after the version", async () => {
    const deck = await publishedDeck({ visibility: "public" });
    const put = env.STORAGE.put.bind(env.STORAGE);
    let failed = 0;
    vi.spyOn(env.STORAGE, "put").mockImplementation((...args: Parameters<R2Bucket["put"]>) => {
      if (args[0] === accessKey(deck.id) && failed === 0) {
        failed += 1;
        return Promise.reject(new Error("R2 is down"));
      }
      return put(...args);
    });

    const response = await send(deck, formOf(await upload()));

    expect(failed).toBe(1);
    expect(response.status).toBe(200);
    const access = await (await env.STORAGE.get(accessKey(deck.id)))?.json<DeckAccess>();
    expect(access).toMatchObject({ current: 2 });
  });

  it("fails, with the version recorded, when the access file cannot be written at all", async () => {
    const deck = await publishedDeck({ visibility: "public" });
    const put = env.STORAGE.put.bind(env.STORAGE);
    vi.spyOn(env.STORAGE, "put").mockImplementation((...args: Parameters<R2Bucket["put"]>) =>
      args[0] === accessKey(deck.id) ? Promise.reject(new Error("R2 is down")) : put(...args),
    );
    const error = vi.spyOn(console, "error").mockImplementation(() => {});

    const response = await send(deck, formOf(await upload()));

    expect(response.status).toBe(500);
    expect(await db.select().from(decks).where(eq(decks.id, deck.id)).get()).toMatchObject({
      currentVersion: 2,
    });
    const access = await (await env.STORAGE.get(accessKey(deck.id)))?.json<DeckAccess>();
    expect(access).toMatchObject({ current: 1 });
    error.mockRestore();
  });
});

describe("a JSON body", () => {
  const Body = z.strictObject({ text: z.string() });
  const app = new Hono().post("/", (c) => api(async () => jsonBody(c, Body), c.req.raw));
  const post = (body: string, headers: Record<string, string> = {}) =>
    app.request("/", { method: "POST", body, headers });

  it("is read when it fits, and refused in the API's own shape when it is not what was asked", async () => {
    expect(await (await post(JSON.stringify({ text: "Nice." }))).json()).toEqual({ text: "Nice." });
    expect(await refused(await post("{"))).toEqual({ status: 400, code: "bad_json" });
    expect(await refused(await post(""))).toEqual({ status: 400, code: "bad_json" });
    expect(await refused(await post(JSON.stringify({ text: 1 })))).toEqual({
      status: 422,
      code: "invalid",
    });
  });

  it("is refused when it is longer than the API reads, whether or not it says so", async () => {
    const long = JSON.stringify({ text: "x".repeat(MAX_JSON_BYTES) });
    expect(await refused(await post(long))).toEqual({ status: 413, code: "too_large" });
    const stream = new Response(long).body;
    const unsaid = await app.request("/", {
      method: "POST",
      body: stream,
      // @ts-expect-error a streamed body needs this in Node's fetch types, which the checker loads.
      duplex: "half",
    });
    expect(await refused(unsaid)).toEqual({ status: 413, code: "too_large" });
    const fits = JSON.stringify({ text: "x".repeat(MAX_JSON_BYTES - 100) });
    expect((await post(fits)).status).toBe(200);
  });
});
