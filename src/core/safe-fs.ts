import { randomUUID } from "node:crypto";
import {
  chmodSync,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, extname, join, relative, resolve, sep } from "node:path";
import { DekError } from "./error.ts";
import { isInside } from "./path.ts";

/**
 * Where `path` really lives, when dek may follow it there, else undefined. A path with no link
 * in it is taken as written. A link must stay inside `root`, keep its name's extension, and not
 * lead into a hidden file or folder: a cloned repository can commit `theme.css -> ../../.env`
 * or `.dek/schema.json -> ~/.zshrc`, and dek must neither publish the one nor overwrite the
 * other. The part of `path` that does not exist yet is judged as written.
 */
export function followInside(path: string, root: string): string | undefined {
  const wanted = resolve(path);
  if (!isInside(wanted, root)) {
    return undefined;
  }
  const realRoot = realpathSync(root);
  const asWritten = join(realRoot, relative(resolve(root), wanted));
  const real = realOf(wanted);
  if (real === asWritten) {
    return real;
  }
  // The real name differs with no link on the way. On a disk that takes `Deck` for `deck`, or one
  // spelling of a letter for another, that is the name as the disk keeps it. Otherwise it is not
  // this path's name at all: a file's real name is read from the file once it is open, and for
  // one another process replaces in that instant, as dev servers racing for one lock do, it can
  // be a name the file no longer has, or the other of its two names while it is linked into place.
  if (!hasLink(realRoot, relative(realRoot, asWritten))) {
    return sameName(real, asWritten) ? real : asWritten;
  }
  const rel = relative(realRoot, real);
  if (
    !isInside(real, realRoot) ||
    rel.split(sep).some((segment) => segment.startsWith(".")) ||
    extname(real) !== extname(wanted)
  ) {
    return undefined;
  }
  return real;
}

/** Whether two paths differ only as a disk that ignores case, or a letter's spelling, would let them. */
function sameName(a: string, b: string): boolean {
  const plain = (path: string) => path.normalize("NFC").toLowerCase();
  return plain(a) === plain(b);
}

/** Whether any part of `rest`, a path under `from`, is a link; a part that is not there ends it. */
function hasLink(from: string, rest: string): boolean {
  let at = from;
  for (const part of rest.split(sep).filter(Boolean)) {
    at = join(at, part);
    try {
      if (lstatSync(at).isSymbolicLink()) {
        return true;
      }
    } catch {
      // Not there, or not to be read: nothing below it is either, and it is judged as written.
      return false;
    }
  }
  return false;
}

/** The deepest part of `path` that exists, with its links resolved, then the rest as written. */
function realOf(path: string): string {
  const rest: string[] = [];
  let head = path;
  for (;;) {
    try {
      return join(realpathSync(head), ...rest);
    } catch {
      const up = dirname(head);
      if (up === head) {
        return path;
      }
      rest.unshift(basename(head));
      head = up;
    }
  }
}

function refused(path: string, root: string): DekError {
  return new DekError(`${relative(root, path) || path} leads outside the project`, {
    path,
    hint: "dek follows a symlink only to a file of the same kind inside the project and outside hidden folders; copy the file instead",
  });
}

/** Like `followInside`, but a path dek may not follow is an error that says why. */
export function requireInside(path: string, root: string): string {
  const real = followInside(path, root);
  if (real === undefined) {
    throw refused(path, root);
  }
  return real;
}

/** A source file's text, or nothing when there is no such file; a link out is an error. */
export function readSourceIfExists(path: string, root: string): string | undefined {
  const real = requireInside(path, root);
  return existsSync(real) ? readFileSync(real, "utf8") : undefined;
}

/** A folder dek writes into, made if missing; a link out of `root` on the way is an error. */
export function outputDir(path: string, root: string): string {
  const real = requireInside(path, root);
  mkdirSync(real, { recursive: true });
  // Making the folders may have followed a dangling link to a folder; look again.
  if (followInside(path, root) !== real) {
    throw refused(path, root);
  }
  return real;
}

/**
 * Where a writer that opens `path` itself, such as Chromium or ffmpeg, may write it: the folders
 * exist, and nothing at the path is a link it would follow. A link that stays inside comes back
 * resolved; a dangling one, which would create its file wherever it points, is removed.
 */
export function outputPath(path: string, root: string): string {
  outputDir(dirname(path), root);
  const real = requireInside(path, root);
  try {
    if (lstatSync(real).isSymbolicLink()) {
      unlinkSync(real);
    }
  } catch {
    /* nothing there yet */
  }
  return real;
}

/**
 * True when a cache entry dek wrote is there: a plain file. A link in its place is not dek's and
 * is removed, so neither a build publishes what it points at nor a new entry is written through it.
 */
export function isCachedFile(path: string): boolean {
  try {
    const stat = lstatSync(path);
    if (stat.isSymbolicLink()) {
      unlinkSync(path);
      return false;
    }
    return stat.isFile();
  } catch {
    return false;
  }
}

/**
 * Write `data` to `path` inside `root`: to a fresh file beside it, then renamed into place, so a
 * reader never sees half a file and a link in the way is replaced rather than written through.
 */
export function writeInside(
  path: string,
  data: string | NodeJS.ArrayBufferView,
  root: string,
  options: { mode?: number } = {},
): void {
  replaceFile(outputPath(path, root), data, options);
}

/**
 * Write `data` to `path` inside `root` only where nothing is, and say whether it did. The file
 * shows under its name whole or not at all, and of two writers that race for the name one gets
 * it: what a lock needs. A link at `path` is something there, wherever it points.
 */
export function createInside(
  path: string,
  data: string | NodeJS.ArrayBufferView,
  root: string,
  options: { mode?: number; link?: (from: string, to: string) => void } = {},
): boolean {
  const target = join(outputDir(dirname(path), root), basename(path));
  const temp = join(dirname(target), `.${basename(target)}.${randomUUID().slice(0, 8)}.tmp`);
  const mode = options.mode !== undefined ? { mode: options.mode } : {};
  const isTaken = (error: unknown): boolean =>
    (error as { code?: string } | null)?.code === "EEXIST";
  writeFileSync(temp, data, { flag: "wx", ...mode });
  try {
    // A second name for the finished file: unlike a rename, it never takes a name in use.
    (options.link ?? linkSync)(temp, target);
    return true;
  } catch (error) {
    if (isTaken(error)) {
      return false;
    }
    if (!NO_LINKS.has((error as { code?: string } | null)?.code ?? "")) {
      throw error;
    }
  } finally {
    rmSync(temp, { force: true });
  }
  // A disk that gives a file one name only: the name is still taken only where none is, and what
  // is given up is that a reader may catch the file before all of it is written. One that did,
  // and took the file for broken, may have replaced it: the name is this writer's only if what is
  // under it now is what it wrote.
  try {
    writeFileSync(target, data, { flag: "wx", ...mode });
  } catch (error) {
    if (isTaken(error)) {
      return false;
    }
    throw error;
  }
  try {
    return Buffer.from(readFileSync(target)).equals(
      typeof data === "string"
        ? Buffer.from(data)
        : Buffer.from(data.buffer, data.byteOffset, data.byteLength),
    );
  } catch {
    return false;
  }
}

/** What linking a file fails with where the disk has no hard links, as exFAT and FAT32 have none. */
const NO_LINKS = new Set(["ENOTSUP", "EOPNOTSUPP", "EPERM", "ENOSYS"]);

/**
 * Write `data` as a new file at `path`, in a folder already known to be inside the project: a
 * link at `path`, such as one planted at a cache entry's predictable name, is replaced, never
 * written through. The new file takes `mode`, else the mode of the file it replaces, as a write
 * in place keeps it, so a script.md only its owner may read stays that way.
 */
export function replaceFile(
  path: string,
  data: string | NodeJS.ArrayBufferView,
  options: { mode?: number } = {},
): void {
  const temp = join(dirname(path), `.${basename(path)}.${randomUUID().slice(0, 8)}.tmp`);
  const mode = options.mode ?? modeOf(path);
  writeFileSync(temp, data, {
    flag: "wx",
    ...(mode !== undefined ? { mode } : {}),
  });
  try {
    // The mode as it was, not as the umask leaves it on a new file.
    if (options.mode === undefined && mode !== undefined) {
      chmodSync(temp, mode);
    }
    renameSync(temp, path);
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
}

/**
 * How often, and how long apart, a writer looks again for another to finish with a shared file:
 * five seconds in all, far longer than any holder takes, so that only a guard no one will let go
 * of is given up on, and a machine too busy to run the holder is waited out.
 */
const HOLD_TRIES = 1000;
const HOLD_PAUSE_MS = 5;

/**
 * Run `change`, which reads the file at `path` and writes it again, as the only process doing so.
 * A file that several processes change, as two dev servers change the project's marks, loses a
 * change when both read it before either writes. So a writer changes it only while it holds
 * `<path>.writing`, made where none is, which settles any race for it, and reads the file once it
 * does. Whoever holds it is a few lines from done, so the wait is short; a holder that died left
 * its process ID in the file, and one that no longer runs is taken over. `tries` is how often a
 * test looks before it gives up.
 */
export function whileHolding<T>(
  path: string,
  root: string,
  change: () => T,
  options: { tries?: number } = {},
): T {
  const guard = `${path}.writing`;
  const pause = new Int32Array(new SharedArrayBuffer(4));
  for (let tries = 0; !createInside(guard, `${process.pid}\n`, root); tries += 1) {
    if (holderIsGone(guard)) {
      removeInside(guard, root);
      continue;
    }
    if (tries >= (options.tries ?? HOLD_TRIES)) {
      throw new DekError(`${relative(root, guard)} says another dekc is writing this file`, {
        path: guard,
        hint: "run this again; if it says the same, remove the file",
      });
    }
    Atomics.wait(pause, 0, 0, HOLD_PAUSE_MS);
  }
  try {
    return change();
  } finally {
    removeInside(guard, root);
  }
}

/** True when the process a guard names no longer runs; false when it does, or the guard says none. */
function holderIsGone(guard: string): boolean {
  let pid: number;
  try {
    pid = Number(readFileSync(guard, "utf8").trim());
  } catch {
    // Removed since it was found there: the next try takes it.
    return false;
  }
  if (!Number.isInteger(pid) || pid <= 0) {
    return false;
  }
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    return (error as { code?: string }).code === "ESRCH";
  }
}

/** What is removed when dek exits, however it exits, unless forgotten first. */
const leftovers = new Set<string>();
let removingAtExit = false;

/**
 * Have `path`, a file or folder dek is working in, removed when dek exits before it is done with
 * it, as when a signal ends dek while ffmpeg runs: a `finally` does not run then, an exit listener
 * does. Returns what forgets the path, for when dek has dealt with it itself.
 */
export function removeAtExit(path: string): () => void {
  // One listener for the process, however many paths come and go.
  if (!removingAtExit) {
    removingAtExit = true;
    process.once("exit", () => {
      for (const leftover of leftovers) {
        rmSync(leftover, { recursive: true, force: true });
      }
    });
  }
  leftovers.add(path);
  return () => leftovers.delete(path);
}

/**
 * A file another program writes itself, such as ffmpeg, put in `path`'s place only once it is
 * whole: the program writes `temp`, a new name beside `path` with the same extension, and `keep`
 * renames it over `path`; `drop` removes it instead, and so does dek's exit before either. `path`
 * is where `outputPath` said such a writer may write.
 */
export function writtenBeside(path: string): { temp: string; keep(): void; drop(): void } {
  const extension = extname(path);
  const temp = join(
    dirname(path),
    `.${basename(path, extension)}.${randomUUID().slice(0, 8)}.tmp${extension}`,
  );
  const forget = removeAtExit(temp);
  const drop = () => {
    rmSync(temp, { force: true });
    forget();
  };
  return {
    temp,
    keep: () => {
      try {
        const mode = modeOf(path);
        if (mode !== undefined) {
          chmodSync(temp, mode);
        }
        renameSync(temp, path);
        forget();
      } catch (error) {
        drop();
        throw error;
      }
    },
    drop,
  };
}

/** The permission bits of the plain file at `path`, if one is there; a link's target is not asked. */
function modeOf(path: string): number | undefined {
  try {
    const stat = lstatSync(path);
    return stat.isFile() ? stat.mode & 0o777 : undefined;
  } catch {
    return undefined;
  }
}

/** Remove every link directly in `dir`, a folder of dek's own output that a writer fills by name. */
export function dropLinks(dir: string): void {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isSymbolicLink()) {
      unlinkSync(join(dir, entry.name));
    }
  }
}

/**
 * Remove `path` inside `root`. A link is removed itself, never what it points at; a path whose
 * folders lead out of `root` is refused, so no link can aim a delete at a file elsewhere.
 */
export function removeInside(
  path: string,
  root: string,
  options: { recursive?: boolean } = {},
): void {
  let isLink = false;
  try {
    isLink = lstatSync(path).isSymbolicLink();
  } catch {
    return;
  }
  const parent = requireInside(dirname(path), root);
  const target = isLink ? join(parent, basename(path)) : requireInside(path, root);
  rmSync(target, { force: true, recursive: options.recursive === true });
}
