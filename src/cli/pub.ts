import { existsSync } from "node:fs";
import { join } from "node:path";
import type { z } from "zod";
import pkg from "../../package.json";
import { shotCommand } from "../core/annotations.ts";
import { type Diagnostic, hasErrors, type Skipped, type SkippedCheck } from "../core/diagnostic.ts";
import { DekError } from "../core/error.ts";
import { shellQuote } from "../core/escape.ts";
import { withFrontmatterKey, withoutFrontmatterKey } from "../core/frontmatter-key.ts";
import { PLAYWRIGHT_INSTALL, type PlaywrightRunner } from "../core/playwright.ts";
import { PubError, request, serverOrigin, UPLOAD_TIMEOUT_MS } from "../core/pub/client.ts";
import { asPending, awaitLogin, pendingLogin, startLogin } from "../core/pub/login.ts";
import { locateQuote } from "../core/pub/quote.ts";
import { forgetKey, type Key, readKey, readStoredKey, tokenFor } from "../core/pub/store.ts";
import {
  deckSource,
  type PreparedVersion,
  prepareVersion,
  refreshPreparedSource,
  requireUploadable,
  sha256,
  writePreparedFiles,
} from "../core/pub/version.ts";
import { readRenames } from "../core/renames.ts";
import { resolveProject } from "../core/resolve.ts";
import { readSourceIfExists, writeInside } from "../core/safe-fs.ts";
import { trackDrawing } from "../core/sandbox.ts";
import {
  CommentList,
  CommentPolicy,
  CommentRow,
  CreateDeckRequest,
  DECK_ID_RE,
  DeckDeleted,
  DeckFound,
  DeckStatus,
  fileName,
  GrantAdded,
  GrantList,
  GrantRemoved,
  KeysRevoked,
  MAX_MANIFEST_BYTES,
  Me,
  PROTOCOL_VERSION,
  PublishResult,
  paths,
  Reply,
  RevokedKey,
  SLUG_TAKEN,
  SlideMapSlide,
  STALE_BASE,
  shotField,
  TALK_PATH,
  VersionManifest,
  Visibility,
} from "../pub/protocol.ts";
import { threadLabel, threadOfLabel } from "../pub/thread.ts";
import type { PubFields } from "./contract.ts";
import type { FlagValues } from "./flags.ts";
import { lintCommand } from "./lint.ts";
import type { ReadableDeck } from "./scope.ts";

type ShotsSkipped = Pick<Skipped, "reason"> & { check: "shots"; hint: string };

/** The contract's shape, with what lint found as core types it. */
type WithFindings<T> = T extends { diagnostics: unknown }
  ? Omit<T, "diagnostics" | "skipped"> & {
      diagnostics: Diagnostic[];
      skipped?: T extends { published: true } ? Array<SkippedCheck | ShotsSkipped> : SkippedCheck[];
    }
  : T;

/** What every `dekc pub` subcommand prints, by its action. */
export type PubResult = WithFindings<PubFields>;

type Flags = Pick<FlagValues, "server">;

/** `dekc pub <words>`, with --server as this run was given it, for a hint to run as written. */
function pubCommand(words: string, flags: Flags): string {
  return flags.server === undefined
    ? `dekc pub ${words}`
    : `dekc pub ${words} --server ${shellQuote(flags.server)}`;
}

/**
 * `dekc pub <subcommand> <deck> <rest>` for a hint: the deck named, so the hint acts on the same
 * deck wherever in the project it is run, not on the deck of the folder it is run in.
 */
function deckCommand(subcommand: string, { deck }: ReadableDeck, flags: Flags, rest = ""): string {
  return pubCommand(`${subcommand} ${shellQuote(deck.name)}${rest && ` ${rest}`}`, flags);
}

/** The key to send to `origin`, or the error that says how to sign in. */
async function requireKey(origin: string, flags: Flags): Promise<Key> {
  const key = await readKey(origin);
  if (key === undefined) {
    throw new DekError(`not signed in to ${origin}`, {
      hint: `run \`${pubCommand("login", flags)}\`; in CI, set DEK_TOKEN to an API key`,
    });
  }
  return key;
}

/** The deck's ID on dek.pub, or the error that says to publish it first. */
function requireDeckId({ deck }: ReadableDeck, flags: Flags): string {
  const id = deck.deck.pub;
  if (id === undefined) {
    throw new DekError(`deck "${deck.name}" is not on dek.pub yet: script.md has no pub:`, {
      path: deck.scriptPath,
      hint: `run \`${pubCommand("publish", flags)}\` first; it writes pub: into script.md`,
    });
  }
  return id;
}

// ---------------------------------------------------------------------------------------------
// Signing in and out.

/**
 * `dekc pub login`. With a sign-in already waiting, wait for its approval; else ask for a code.
 * With `--json`, a new code is printed at once, for an agent to show a person, and the next run
 * waits; without it, the code goes to stderr and the same run waits.
 */
export async function loginCommand(flags: FlagValues): Promise<PubResult> {
  const origin = serverOrigin(flags.server);
  const waiting = pendingLogin(origin);
  const login = waiting ?? (await startLogin(origin));
  if (waiting === undefined && flags.json === true) {
    return {
      action: "login",
      server: origin,
      ...asPending(login),
      next: `${pubCommand("login", flags)} --json`,
    };
  }
  if (flags.json !== true) {
    const minutes = Math.max(1, Math.round((Date.parse(login.expiresAt) - Date.now()) / 60_000));
    process.stderr.write(
      `open ${login.url} and enter ${login.userCode} to sign in (the code works for ${minutes} min)\nwaiting for the approval...\n`,
    );
  }
  // An agent's call waits a minute at most, then hears that the code still waits.
  const answer = await awaitLogin(
    origin,
    login,
    flags.json === true ? { budgetMs: JSON_WAIT_MS } : {},
  );
  if (answer.status === "pending") {
    return {
      action: "login",
      server: origin,
      ...answer,
      next: `${pubCommand("login", flags)} --json`,
    };
  }
  return {
    action: "login",
    server: origin,
    ...answer,
    ...(tokenFor(origin) !== undefined
      ? {
          warning:
            "DEK_TOKEN is set for this server and is sent instead of the key login kept; unset DEK_TOKEN to use it",
        }
      : {}),
  };
}

/** How long one `dekc pub login --json` waits for the approval before it says it still waits. */
const JSON_WAIT_MS = 60 * 1000;

/**
 * `dekc pub logout`: revoke the key login kept, then forget it, even when the server is away. A key
 * in DEK_TOKEN is the user's own, to unset.
 */
export async function logoutCommand(flags: FlagValues): Promise<PubResult> {
  const origin = serverOrigin(flags.server);
  if (flags.all === true) {
    return logoutEverywhere(origin, flags);
  }
  const key = await readStoredKey(origin);
  let revoked = false;
  let reason: string | undefined;
  if (key !== undefined) {
    try {
      const answer = await request(
        origin,
        { method: "DELETE", path: paths.revokeKey, what: "the API key", key },
        RevokedKey,
      );
      revoked = answer.revoked;
      if (!revoked) {
        reason = "the server did not know the key, which no longer works";
      }
    } catch (error) {
      reason = `${error instanceof Error ? error.message : String(error)}; the key still works until it is revoked on dek.pub`;
    }
  }
  const forgotten = await forgetKey(origin);
  return {
    action: "logout",
    server: origin,
    revoked,
    forgotten,
    ...(reason !== undefined ? { reason } : {}),
  };
}

/**
 * `dekc pub logout --all`: revoke every key of the account, with the key there is here, DEK_TOKEN
 * or the one login kept, then forget the one kept. Unlike `logout`, it fails when the server does
 * not revoke them, and keeps the key, to be run again.
 */
async function logoutEverywhere(origin: string, flags: Flags): Promise<PubResult> {
  const key = await readKey(origin);
  if (key === undefined) {
    throw new DekError(`not signed in to ${origin}`, {
      hint: `run \`${pubCommand("login", flags)}\`, then \`${pubCommand("logout --all", flags)}\`; or revoke the keys on ${origin}/settings`,
    });
  }
  const answer = await request(
    origin,
    { method: "DELETE", path: paths.myKeys, what: "the account's API keys", key },
    KeysRevoked,
  );
  const forgotten = await forgetKey(origin);
  return {
    action: "logout",
    server: origin,
    revoked: true,
    forgotten,
    revokedKeys: answer.revoked,
  };
}

/** `dekc pub whoami`. */
export async function whoamiCommand(flags: FlagValues): Promise<PubResult> {
  const origin = serverOrigin(flags.server);
  const key = await requireKey(origin, flags);
  const me = await request(
    origin,
    { method: "GET", path: paths.me, what: "your account", key },
    Me,
  );
  return { action: "whoami", server: origin, me, key: key.source };
}

// ---------------------------------------------------------------------------------------------
// Publishing.

/**
 * A deck folder's name as a slug dek.pub takes: lowercase letters, digits, and hyphens. A name
 * with none of those, such as one in Japanese, becomes `deck-` and eight hex digits of its hash,
 * so two such decks do not take the same slug.
 */
export function deckSlug(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 63)
    .replace(/-+$/, "");
  return slug === "" ? `deck-${sha256(new TextEncoder().encode(name)).slice(0, 8)}` : slug;
}

/** The slug a first publish asks for: --slug, checked, or the folder's name as a slug. */
function newSlug({ deck }: ReadableDeck, flags: FlagValues): string {
  if (flags.slug === undefined) {
    return deckSlug(deck.name);
  }
  if (deck.deck.pub !== undefined) {
    throw new DekError(
      `--slug names the slug of a new deck, and deck "${deck.name}" is on dek.pub`,
      {
        path: deck.scriptPath,
        hint: "drop --slug; a deck keeps the slug it was made with",
      },
    );
  }
  if (!CreateDeckRequest.shape.slug.safeParse(flags.slug).success) {
    throw new DekError(`invalid --slug "${flags.slug}"`, {
      hint: "--slug takes up to 63 lowercase letters, digits, and hyphens, starting with a letter or a digit, like why-dek-2026",
    });
  }
  return flags.slug;
}

/**
 * Refuse, before anything is built or sent, frontmatter, slide metadata, or a message outside the
 * bounds dek.pub keeps: the constraints are the manifest's own.
 */
function requireSendable({ deck }: ReadableDeck, flags: FlagValues): void {
  const fields: Array<[string, string | undefined, z.ZodString, string]> = [
    ["title", deck.deck.title, VersionManifest.shape.title, "shorten title: in the frontmatter"],
    [
      "description",
      deck.deck.description,
      VersionManifest.shape.description.unwrap(),
      "shorten description: in the frontmatter",
    ],
    [
      "event",
      deck.deck.event,
      VersionManifest.shape.event.unwrap(),
      "shorten event: in the frontmatter",
    ],
    ["message", flags.message, VersionManifest.shape.message.unwrap(), "shorten --message"],
  ];
  for (const [name, value, schema, fix] of fields) {
    const most = schema.maxLength;
    if (value !== undefined && most !== null && value.length > most) {
      throw new DekError(
        `the ${name} is ${value.length} characters, and dek.pub keeps ${most} at most`,
        {
          ...(name === "message" ? {} : { path: deck.scriptPath }),
          hint: `${fix}, then publish again`,
        },
      );
    }
  }
  const formatted: Array<[string, unknown, z.ZodType, string]> = [
    ["date", deck.deck.date, VersionManifest.shape.date, "write date: as YYYY-MM-DD in script.md"],
    [
      "duration",
      deck.deck.duration,
      VersionManifest.shape.duration,
      "write duration: in minutes like 12m in script.md",
    ],
    [
      "lang",
      deck.deck.lang,
      VersionManifest.shape.lang,
      "write lang: as a BCP 47 tag like ja or en-US in script.md",
    ],
  ];
  for (const [name, value, schema, fix] of formatted) {
    if (value !== undefined && !schema.safeParse(value).success) {
      throw new DekError(`invalid ${name} "${String(value)}" for dek.pub`, {
        path: deck.scriptPath,
        hint: `${fix}, then publish again`,
      });
    }
  }
  const maxSlug = SlideMapSlide.shape.slug.maxLength;
  const maxSlideTitle = SlideMapSlide.shape.title.maxLength;
  for (const section of deck.deck.sections) {
    if (maxSlug !== null && section.slug.length > maxSlug) {
      throw new DekError(
        `the slug "${section.slug}" is ${section.slug.length} characters, and dek.pub keeps ${maxSlug} at most`,
        {
          path: deck.scriptPath,
          line: section.line,
          hint: "shorten the slide's slug in script.md, then publish again",
        },
      );
    }
    if (!SlideMapSlide.shape.slug.safeParse(section.slug).success) {
      throw new DekError(`invalid slide slug "${section.slug}" for dek.pub`, {
        path: deck.scriptPath,
        line: section.line,
        hint: "use lowercase letters, digits, and hyphens with at least one letter, then publish again",
      });
    }
    if (maxSlideTitle !== null && section.title.length > maxSlideTitle) {
      throw new DekError(
        `the title of slide "${section.slug}" is ${section.title.length} characters, and dek.pub keeps ${maxSlideTitle} at most`,
        {
          path: deck.scriptPath,
          line: section.line,
          hint: "shorten the slide's heading in script.md, then publish again",
        },
      );
    }
  }
}

function buildManifest(input: {
  project: ReadableDeck["project"];
  deck: ReadableDeck["deck"];
  version: PreparedVersion;
  warnings: number;
  base: number | null;
  message: string | undefined;
}): VersionManifest {
  const { project, deck, version, warnings, base, message } = input;
  const { description, event, date, duration, lang } = deck.deck;
  return {
    protocol: PROTOCOL_VERSION,
    dekVersion: pkg.version,
    deck: deck.name,
    title: deck.deck.title,
    ...(description !== undefined ? { description } : {}),
    ...(event !== undefined ? { event } : {}),
    ...(date !== undefined ? { date } : {}),
    ...(duration !== undefined ? { duration } : {}),
    lang,
    base,
    slideMap: version.slideMap,
    lint: { errors: 0, warnings },
    // Every rename recorded: the server takes each once, by its from, to, and time.
    renames: readRenames(project.root, deck.name),
    ...(message !== undefined ? { message } : {}),
    files: Object.fromEntries(version.files.map((file) => [file.field, file.sha256])),
    shots: Object.fromEntries((version.shots ?? []).map((shot) => [shot.slug, shot.sha256])),
  };
}

function requireValidManifest(manifest: VersionManifest, scriptPath: string): void {
  const parsed = VersionManifest.safeParse(manifest);
  if (parsed.success) {
    const bytes = Buffer.byteLength(JSON.stringify(manifest));
    if (bytes > MAX_MANIFEST_BYTES) {
      const mebibytes = (n: number) => (n / 1024 / 1024).toFixed(1).replace(/\.0$/, "");
      throw new DekError(
        `cannot publish: the manifest is ${mebibytes(bytes)} MiB, and dek.pub takes ${mebibytes(MAX_MANIFEST_BYTES)} MiB at most`,
        {
          path: scriptPath,
          hint: "the slides' scripts make most of it; shorten them or split the deck, then publish again",
        },
      );
    }
    return;
  }
  const issue = parsed.error.issues[0];
  const field = issue && issue.path.length > 0 ? `${issue.path.join(".")}: ` : "";
  const reason = issue ? issue.message : "does not match the dek.pub manifest";
  throw new DekError(`cannot publish: manifest ${field}${reason}`, {
    path: scriptPath,
    hint: "fix the deck metadata in script.md, then publish again",
  });
}

/**
 * `dekc pub publish`: lint as `dekc lint` does, and stop on an error; build the talk for each
 * reader, take the slides' pictures, and upload the lot as the deck's next version, making the
 * deck on dek.pub first when script.md names none.
 */
export async function publishCommand(
  target: ReadableDeck,
  options: { cwd: string; flags: FlagValues; runner?: PlaywrightRunner },
): Promise<PubResult> {
  const { project } = target;
  let { deck } = target;
  const { flags } = options;
  const origin = serverOrigin(flags.server);
  const slug = newSlug(target, flags);
  requireSendable(target, flags);
  const key = await requireKey(origin, flags);
  const lint = await lintCommand({ project, decks: [deck], deck }, { cwd: options.cwd });
  const skippedLint = lint.skipped ?? [];
  if (hasErrors(lint.diagnostics)) {
    return {
      action: "publish",
      published: false,
      server: origin,
      diagnostics: lint.diagnostics,
      ...(skippedLint.length > 0 ? { skipped: skippedLint } : {}),
    };
  }

  // Build, check size, and validate the manifest before touching dek.pub or script.md.
  const { playerScript, pluginPageScripts } = await import("../runtime/player.ts");
  const prepared = await trackDrawing(async () =>
    prepareVersion(
      { project, deck },
      {
        playerScript: await playerScript(),
        pluginScripts: await pluginPageScripts(),
        ...(options.runner ? { runner: options.runner } : {}),
      },
    ),
  );
  let version = prepared.value;
  const { unsandboxed } = prepared;
  let id = deck.deck.pub;
  requireUploadable(version, deck.dir, id === undefined ? 512 : 0);
  let manifest = buildManifest({
    project,
    deck,
    version,
    warnings: lint.diagnostics.length,
    base: null,
    message: flags.message,
  });
  requireValidManifest(manifest, deck.scriptPath);

  let base: number | null = null;
  let frontmatterWritten = false;
  if (id === undefined) {
    const created = await createDeck(origin, key, { slug, title: deck.deck.title }, flags);
    id = created.id;
    // Before the upload, so a failed one leaves the next publish on the same deck.
    writePubId(target, id);
    frontmatterWritten = true;
    // The line pub: added moves every heading below it and changes script.md; refresh source.tar
    // and slideMap from disk so the upload matches what `dekc pub status` compares against.
    deck = reread(target);
    version = refreshPreparedSource({ project, deck }, version);
    requireUploadable(version, deck.dir);
    manifest = buildManifest({
      project,
      deck,
      version,
      warnings: lint.diagnostics.length,
      base: null,
      message: flags.message,
    });
    requireValidManifest(manifest, deck.scriptPath);
  } else {
    const status = await request(
      origin,
      { method: "GET", path: paths.deck(id), what: "the deck", key },
      DeckStatus,
    );
    base = status.current;
    manifest = { ...manifest, base };
    requireValidManifest(manifest, deck.scriptPath);
  }

  writePreparedFiles({ project, deck }, version);
  const form = new FormData();
  form.append("manifest", JSON.stringify(manifest));
  for (const file of version.files) {
    form.append(file.field, new Blob([file.bytes], { type: file.type }), fileName(file.field));
  }
  for (const shot of version.shots ?? []) {
    form.append(
      shotField(shot.slug),
      new Blob([shot.bytes], { type: "image/png" }),
      `${shot.slug}.png`,
    );
  }
  let published: PublishResult;
  try {
    published = await request(
      origin,
      {
        method: "POST",
        path: paths.versions(id),
        what: "the new version",
        key,
        form,
        timeoutMs: UPLOAD_TIMEOUT_MS,
      },
      PublishResult,
    );
  } catch (error) {
    if (error instanceof PubError && error.status === 409 && error.code === STALE_BASE) {
      throw new DekError("another version of the deck was published since this run looked", {
        hint: `run \`${pubCommand("status", flags)}\` to see the current version, then \`${pubCommand("publish", flags)}\` again`,
        cause: error,
      });
    }
    throw error;
  }
  const bytes = (field: string) => ({
    bytes: version.files.find((file) => file.field === field)?.bytes.byteLength ?? 0,
  });
  const skipped = [
    ...skippedLint,
    ...(version.shots === undefined
      ? [
          {
            check: "shots" as const,
            reason: "Playwright is not installed",
            hint: `${PLAYWRIGHT_INSTALL}, then run \`${pubCommand("publish", flags)}\` again`,
          },
        ]
      : []),
  ];
  return {
    action: "publish",
    published: true,
    server: origin,
    id: published.id,
    n: published.n,
    url: published.url,
    current: published.current,
    visibility: published.visibility,
    builds: { full: bytes("full"), public: bytes("public"), bare: bytes("bare") },
    shots: version.shots?.length ?? 0,
    diagnostics: lint.diagnostics,
    ...(skipped.length > 0 ? { skipped } : {}),
    ...(unsandboxed ? { unsandboxed } : {}),
    frontmatterWritten,
    changed: frontmatterWritten ? [deck.scriptPath] : [],
  };
}

/** Make the deck on dek.pub; a slug already taken says how to pick another. */
async function createDeck(
  origin: string,
  key: Key,
  body: { slug: string; title: string },
  flags: FlagValues,
): Promise<DeckStatus> {
  try {
    return await request(
      origin,
      { method: "POST", path: paths.decks, what: "a new deck", key, json: body },
      DeckStatus,
    );
  } catch (error) {
    if (error instanceof PubError && error.code === SLUG_TAKEN) {
      throw new DekError(error.message, {
        hint: `pass --slug <slug> to make this deck under another slug, or put the ID of the deck at ${body.slug} in pub: in script.md to publish onto it; \`${pubCommand("status", flags)}\` reads a deck by its pub:`,
        cause: error,
      });
    }
    throw error;
  }
}

/** The deck as script.md has it now, after publish changed it. */
function reread({ project, deck }: ReadableDeck): ReadableDeck["deck"] {
  const fresh = resolveProject(project.root).decks.find((entry) => entry.name === deck.name);
  if (fresh === undefined) {
    throw new DekError(`deck "${deck.name}" no longer reads after pub: was written`, {
      path: deck.scriptPath,
      hint: "run `dekc lint` to see why, then publish again",
    });
  }
  return fresh;
}

function writePubId({ project, deck }: ReadableDeck, id: string): void {
  const source = readSourceIfExists(deck.scriptPath, project.root) ?? "";
  writeInside(deck.scriptPath, withFrontmatterKey(source, "pub", id), project.root);
}

// ---------------------------------------------------------------------------------------------
// The deck on dek.pub.

/** `dekc pub status`: the deck as dek.pub has it, and whether its current version is this source. */
export async function statusCommand(target: ReadableDeck, flags: FlagValues): Promise<PubResult> {
  const origin = serverOrigin(flags.server);
  const id = requireDeckId(target, flags);
  const key = await requireKey(origin, flags);
  const status = await request(
    origin,
    { method: "GET", path: paths.deck(id), what: "the deck", key },
    DeckStatus,
  );
  const source = sha256(deckSource(target));
  return {
    action: "status",
    server: origin,
    ...status,
    local: { source, published: status.files.source === source },
  };
}

const SHARE_FLAGS =
  "--visibility team|private|link|public, --script shown|hidden, --embed on|off, --comments off|signed-in, or --new-link";

/**
 * `dekc pub share`: who may open the deck, read its script, embed it, and comment; and, with
 * `--new-link`, a new key in a `link` deck's URL.
 */
export async function shareCommand(target: ReadableDeck, flags: FlagValues): Promise<PubResult> {
  const origin = serverOrigin(flags.server);
  const change = {
    ...(flags.visibility !== undefined ? { visibility: Visibility.parse(flags.visibility) } : {}),
    ...(flags.script !== undefined ? { scriptPublic: flags.script === "shown" } : {}),
    ...(flags.embed !== undefined ? { embed: flags.embed === "on" } : {}),
    ...(flags.comments !== undefined ? { comments: CommentPolicy.parse(flags.comments) } : {}),
    ...(flags["new-link"] === true ? { newLink: true as const } : {}),
  };
  if (Object.keys(change).length === 0) {
    throw new DekError("dekc pub share needs a setting to change", {
      hint: `pass ${SHARE_FLAGS}; \`${deckCommand("status", target, flags)}\` shows the settings now`,
    });
  }
  const id = requireDeckId(target, flags);
  const key = await requireKey(origin, flags);
  const status = await request(
    origin,
    {
      method: "PATCH",
      path: paths.deck(id),
      what: "the deck's settings",
      key,
      json: change,
    },
    DeckStatus,
  );
  return { action: "share", server: origin, ...status };
}

/**
 * `dekc pub open`: the deck's URL, opened in the browser in text mode. `--json` opens nothing: an
 * agent asked for the address, not for a window on someone's screen.
 */
export async function openCommand(target: ReadableDeck, flags: FlagValues): Promise<PubResult> {
  const origin = serverOrigin(flags.server);
  const id = requireDeckId(target, flags);
  const key = await requireKey(origin, flags);
  const status = await request(
    origin,
    { method: "GET", path: paths.deck(id), what: "the deck", key },
    DeckStatus,
  );
  const url = deckUrl(status.url, origin);
  if (flags.json !== true) {
    const { openInBrowser } = await import("./open-url.ts");
    await openInBrowser(url);
  }
  return { action: "open", server: origin, url };
}

/**
 * The deck's URL as the server gave it, when it is a web page on that server: anything else, such
 * as a `file:` URL or another host, is not opened, nor handed to an agent to open.
 */
function deckUrl(raw: string, origin: string): string {
  let url: URL | undefined;
  try {
    url = new URL(raw);
  } catch {
    url = undefined;
  }
  if (!url || !["http:", "https:"].includes(url.protocol) || url.origin !== origin) {
    throw new DekError(`${origin} gave the deck an address that is not one of its pages`, {
      hint: "check that --server or DEK_PUB_SERVER names a dek.pub",
    });
  }
  return url.href;
}

// ---------------------------------------------------------------------------------------------
// Deleting a talk, for good: dek.pub keeps nothing of it, and its slug is free again.

/** What deleting a talk takes with it, as the hint that asks for `--yes` says. */
const DELETES = "the talk, its versions, and every comment, like, and share on it";

/**
 * `dekc pub delete`: delete the deck on dek.pub, then take `pub:` out of script.md, so the next
 * publish makes a new deck at the slug. Without `--yes`, nothing is sent; a deck dek.pub no longer
 * has leaves `pub:` as it was.
 */
export async function deleteCommand(target: ReadableDeck, flags: FlagValues): Promise<PubResult> {
  const origin = serverOrigin(flags.server);
  const id = requireDeckId(target, flags);
  if (flags.yes !== true) {
    throw new DekError(
      `deleting deck "${target.deck.name}" (${id}) from dek.pub cannot be undone`,
      { hint: `run \`${deckCommand("delete", target, flags, "--yes")}\` to delete ${DELETES}` },
    );
  }
  const key = await requireKey(origin, flags);
  const deleted = await deleteDeck(origin, id, key);
  const { project, deck } = target;
  const source = readSourceIfExists(deck.scriptPath, project.root) ?? "";
  writeInside(deck.scriptPath, withoutFrontmatterKey(source, "pub"), project.root);
  return {
    action: "delete",
    server: origin,
    id: deleted.id,
    owner: deleted.owner,
    slug: deleted.slug,
    changed: [deck.scriptPath],
  };
}

/**
 * `dekc pub takedown <talk>`: delete a talk named by its URL or its deck ID, as an operator of
 * dek.pub deletes another's; no project is needed. Without `--yes`, nothing is sent.
 */
export async function takedownCommand(talk: string, flags: FlagValues): Promise<PubResult> {
  const origin = serverOrigin(flags.server);
  const named = talkNamed(talk, origin);
  if (flags.yes !== true) {
    throw new DekError(`taking ${talk} down from dek.pub cannot be undone`, {
      hint: `run \`${pubCommand(`takedown ${shellQuote(talk)} --yes`, flags)}\` to delete ${DELETES}`,
    });
  }
  const key = await requireKey(origin, flags);
  // A takedown has no project, so a 404 is not about pub: in script.md.
  const notFound = `only the talk's owner or an operator of this dek.pub can take it down: check the talk's URL or deck ID, and that \`${pubCommand("whoami", flags)}\` names one of them`;
  const id =
    "id" in named
      ? named.id
      : (
          await request(
            origin,
            {
              method: "GET",
              path: paths.talk(named.handle, named.slug),
              what: "the talk",
              key,
              notFound,
            },
            DeckFound,
          )
        ).id;
  const deleted = await deleteDeck(origin, id, key, notFound);
  return {
    action: "takedown",
    server: origin,
    id: deleted.id,
    owner: deleted.owner,
    slug: deleted.slug,
  };
}

/** The deck a takedown names: by its ID as it is, or by its talk's URL on the server asked. */
function talkNamed(
  word: string,
  origin: string,
): { id: string } | { handle: string; slug: string } {
  if (DECK_ID_RE.test(word)) {
    return { id: word };
  }
  let url: URL | undefined;
  try {
    url = new URL(word);
  } catch {
    url = undefined;
  }
  const match = url?.origin === origin ? TALK_PATH.exec(url.pathname) : null;
  if (!match?.[1] || !match[2]) {
    throw new DekError(`${word} is not a talk on ${origin}`, {
      hint: "pass the talk's URL as dek.pub shows it, `/@handle/slug`, or its deck ID, `d_…`; --server names another dek.pub",
    });
  }
  return { handle: match[1].toLowerCase(), slug: match[2].toLowerCase() };
}

function deleteDeck(origin: string, id: string, key: Key, notFound?: string) {
  return request(
    origin,
    {
      method: "DELETE",
      path: paths.deck(id),
      what: "deleting the deck",
      key,
      ...(notFound !== undefined ? { notFound } : {}),
    },
    DeckDeleted,
  );
}

// ---------------------------------------------------------------------------------------------
// Grants: who the deck is shared with, as the manage page lists them.

function grantList(origin: string, id: string, key: Key) {
  return request(
    origin,
    { method: "GET", path: paths.grants(id), what: "who the deck is shared with", key },
    GrantList,
  );
}

/** `dekc pub grants`: the people the deck is shared with, oldest grant first. */
export async function grantsCommand(target: ReadableDeck, flags: FlagValues): Promise<PubResult> {
  const origin = serverOrigin(flags.server);
  const id = requireDeckId(target, flags);
  const key = await requireKey(origin, flags);
  const { grants } = await grantList(origin, id, key);
  return { action: "grants", server: origin, grants };
}

/**
 * `dekc pub grants add <who>`: share the deck with a handle or an email address, or change what
 * an earlier share allows. What `--role` and `--side` leave out, dek.pub fills in: `view` and
 * `guest` for a new grant, what it had for one already made. Only a new grant is mailed.
 */
export async function grantAddCommand(
  target: ReadableDeck,
  who: string,
  flags: FlagValues,
): Promise<PubResult> {
  const origin = serverOrigin(flags.server);
  const id = requireDeckId(target, flags);
  const key = await requireKey(origin, flags);
  const { invited, ...grant } = await request(
    origin,
    {
      method: "POST",
      path: paths.grants(id),
      what: `sharing the deck with ${who}`,
      key,
      json: {
        who,
        ...(flags.role !== undefined ? { role: flags.role } : {}),
        ...(flags.side !== undefined ? { side: flags.side } : {}),
      },
    },
    GrantAdded,
  );
  return { action: "grant", server: origin, grant, invited };
}

/**
 * `dekc pub grants remove <who>`: stop sharing the deck with someone, named by handle, by the
 * address a grant waits on, or by the grant's ID. One the deck does not have is refused before
 * anything is removed, since dek.pub answers a DELETE of any ID the same.
 */
export async function grantRemoveCommand(
  target: ReadableDeck,
  who: string,
  flags: FlagValues,
): Promise<PubResult> {
  const origin = serverOrigin(flags.server);
  const id = requireDeckId(target, flags);
  const key = await requireKey(origin, flags);
  const { grants } = await grantList(origin, id, key);
  const name = who.replace(/^@/, "").toLowerCase();
  const grant = grants.find((row) => row.id === who || row.who.toLowerCase() === name);
  if (grant === undefined) {
    throw new DekError(`deck "${target.deck.name}" is not shared with ${who}`, {
      hint: `\`${pubCommand("grants", flags)}\` lists who it is shared with; a grant by address an account has claimed is listed by its handle`,
    });
  }
  await request(
    origin,
    { method: "DELETE", path: paths.grant(id, grant.id), what: `the grant to ${who}`, key },
    GrantRemoved,
  );
  return { action: "revoke", server: origin, grant };
}

// ---------------------------------------------------------------------------------------------
// Comments.

/** `dekc pub comments`: the comments on the deck, each placed in the files as they are now. */
export async function commentsCommand(target: ReadableDeck, flags: FlagValues): Promise<PubResult> {
  const origin = serverOrigin(flags.server);
  const id = requireDeckId(target, flags);
  const key = await requireKey(origin, flags);
  const list = await request(
    origin,
    {
      method: "GET",
      path: paths.comments(id),
      what: "the deck's comments",
      key,
      query: { status: flags.status ?? "open" },
    },
    CommentList,
  );
  return {
    action: "comments",
    server: origin,
    comments: list.comments.map((row) => localComment(target, row)),
  };
}

/** A slide's own HTML file, as an element target names it: `slides/<slug>.html`. */
const SLIDE_FILE = /^slides\/[a-z0-9-]+\.html$/;

/** A comment with each target where the deck has it now, as `dekc annotations` places a note's. */
function localComment({ project, deck }: ReadableDeck, row: CommentRow) {
  const source = readSourceIfExists(deck.scriptPath, project.root) ?? "";
  const sections = deck.deck.sections;
  const index = sections.findIndex((section) => section.slug === row.slug);
  const range =
    index < 0
      ? { from: 1, to: source.split("\n").length }
      : {
          from: sections[index]?.line ?? 1,
          to: (sections[index + 1]?.line ?? source.split("\n").length + 1) - 1,
        };
  return {
    ...row,
    targets: row.targets.map((target) => {
      if (target.kind === "element") {
        // Another person wrote the path; only a slide's own file of this deck is followed.
        const file = SLIDE_FILE.test(target.path) ? join(deck.dir, target.path) : undefined;
        return {
          ...target,
          path: file ?? null,
          found: file !== undefined && existsSync(file),
        };
      }
      const place = locateQuote(source, target, range);
      return {
        ...target,
        path: deck.scriptPath,
        line: place?.line ?? null,
        column: place?.column ?? null,
        found: place !== undefined,
      };
    }),
    shot: shotCommand(deck.name, row.slug, row.step),
  };
}

/**
 * The ID of the comment `word` names: an ID as dek.pub gives it, or its number in the deck as
 * `dekc pub comments` lists it, a team thread's with a T before it.
 */
async function commentId(
  origin: string,
  deckId: string,
  key: Key,
  word: string,
  flags: Flags,
): Promise<string> {
  const label = threadOfLabel(word);
  if (!label) {
    return word;
  }
  const list = await request(
    origin,
    {
      method: "GET",
      path: paths.comments(deckId),
      what: "the deck's comments",
      key,
      query: { status: "all" },
    },
    CommentList,
  );
  const found = list.comments.find(
    (row) => row.number === label.number && row.scope === label.scope,
  );
  if (found === undefined) {
    throw new DekError(`the deck has no comment ${threadLabel(label)}`, {
      hint: `run \`${pubCommand("comments --status all", flags)}\` to see each comment's number`,
    });
  }
  return found.id;
}

/** `dekc pub comments reply <id> <text>`. */
export async function replyCommand(
  target: ReadableDeck,
  args: { id: string; text: string },
  flags: FlagValues,
): Promise<PubResult> {
  const origin = serverOrigin(flags.server);
  const id = requireDeckId(target, flags);
  const key = await requireKey(origin, flags);
  const comment = await commentId(origin, id, key, args.id, flags);
  const reply = await request(
    origin,
    {
      method: "POST",
      path: paths.replies(id, comment),
      what: "the reply",
      key,
      json: { text: args.text },
    },
    Reply,
  );
  return { action: "reply", server: origin, comment, reply };
}

/** `dekc pub comments resolve <id>` and `reopen <id>`. */
export async function settleCommand(
  target: ReadableDeck,
  action: "resolve" | "reopen",
  word: string,
  flags: FlagValues,
): Promise<PubResult> {
  const origin = serverOrigin(flags.server);
  const id = requireDeckId(target, flags);
  const key = await requireKey(origin, flags);
  const comment = await commentId(origin, id, key, word, flags);
  const row = await request(
    origin,
    {
      method: "POST",
      path: action === "resolve" ? paths.resolve(id, comment) : paths.reopen(id, comment),
      what: action === "resolve" ? "resolving the comment" : "reopening the comment",
      key,
    },
    CommentRow,
  );
  return { action, server: origin, comment, status: row.status };
}
