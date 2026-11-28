import { describe, expect, test } from "bun:test";
import { lstatSync, readdirSync, readFileSync, statSync } from "node:fs";
import { chmod, mkdir, readFile, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DekError } from "../../src/core/error.ts";
import {
  createInside,
  followInside,
  outputPath,
  readSourceIfExists,
  removeInside,
  whileHolding,
  writeInside,
  writtenBeside,
} from "../../src/core/safe-fs.ts";
import { withTempDir } from "../helpers/fs.ts";

/** A project at `<dir>/proj` and a file outside it that no link may reach. */
async function withProject(fn: (root: string, outside: string) => Promise<void>): Promise<void> {
  await withTempDir(async (dir) => {
    const root = join(dir, "proj");
    await mkdir(join(root, "decks", "talk", "slides"), { recursive: true });
    const outside = join(dir, "secret.css");
    await writeFile(outside, "SECRET");
    await fn(root, outside);
  });
}

describe("followInside", () => {
  test("takes a path with no link in it as written, hidden folders included", async () => {
    await withProject(async (root) => {
      const path = join(root, ".dek", "schema.json");
      expect(followInside(path, root)).toBe(path);
    });
  });

  test("follows a link to a file of the same kind elsewhere in the project", async () => {
    await withProject(async (root) => {
      await writeFile(join(root, "theme.css"), "shared");
      const link = join(root, "decks", "talk", "theme.css");
      await symlink("../../theme.css", link);
      expect(followInside(link, root)).toBe(join(root, "theme.css"));
    });
  });

  test("refuses a link out of the project", async () => {
    await withProject(async (root, outside) => {
      const link = join(root, "decks", "talk", "theme.css");
      await symlink(outside, link);
      expect(followInside(link, root)).toBeUndefined();
    });
  });

  test("refuses a link into a hidden file or folder, where .env and .git live", async () => {
    await withProject(async (root) => {
      await mkdir(join(root, ".git"));
      await writeFile(join(root, ".git", "config.css"), "token");
      await writeFile(join(root, ".env.css"), "token");
      const deck = join(root, "decks", "talk");
      await symlink("../../.git/config.css", join(deck, "a.css"));
      await symlink("../../.env.css", join(deck, "b.css"));
      expect(followInside(join(deck, "a.css"), root)).toBeUndefined();
      expect(followInside(join(deck, "b.css"), root)).toBeUndefined();
    });
  });

  test("refuses a link that changes what kind of file it names", async () => {
    await withProject(async (root) => {
      await writeFile(join(root, "notes.txt"), "private");
      const link = join(root, "decks", "talk", "theme.css");
      await symlink("../../notes.txt", link);
      expect(followInside(link, root)).toBeUndefined();
    });
  });

  test("judges a linked folder by where the file really is", async () => {
    await withProject(async (root, outside) => {
      const deck = join(root, "decks", "talk");
      await symlink(join(outside, ".."), join(deck, "dist"));
      expect(followInside(join(deck, "dist", "talk.html"), root)).toBeUndefined();
    });
  });

  test("refuses a path outside the root as written", async () => {
    await withProject(async (root, outside) => {
      expect(followInside(outside, root)).toBeUndefined();
    });
  });
});

describe("followInside beside another process", () => {
  test("gives a file its own name while others replace it, as dev servers racing for a lock do", async () => {
    await withTempDir(async (root) => {
      await mkdir(join(root, ".dek", "servers"), { recursive: true });
      const path = join(root, ".dek", "servers", "talk.json");
      const replacer = join(import.meta.dir, "..", "helpers", "fake-replacer.ts");
      const replacers = [0, 1].map(() =>
        Bun.spawn(["bun", replacer, path], { stdin: "pipe", stdout: "pipe", stderr: "inherit" }),
      );
      try {
        for (const each of replacers) {
          const { value } = await each.stdout.getReader().read();
          expect(new TextDecoder().decode(value)).toBe("ready\n");
        }
        const asked = followInside(path, root);
        const other = new Set<string | undefined>();
        const until = Date.now() + 500;
        while (Date.now() < until) {
          const real = followInside(path, root);
          if (real !== asked) {
            other.add(real);
          }
        }
        expect([...other]).toEqual([]);
      } finally {
        for (const each of replacers) {
          each.stdin.write("stop\n");
          each.stdin.end();
        }
        await Promise.all(replacers.map((each) => each.exited));
      }
    });
  }, 30_000);
});

describe("readSourceIfExists", () => {
  test("reads a file in the project, and nothing for a missing one", async () => {
    await withProject(async (root) => {
      const path = join(root, "decks", "talk", "theme.css");
      expect(readSourceIfExists(path, root)).toBeUndefined();
      await writeFile(path, "body{}");
      expect(readSourceIfExists(path, root)).toBe("body{}");
    });
  });

  test("names the file and the rule when a link leads out", async () => {
    await withProject(async (root, outside) => {
      const link = join(root, "decks", "talk", "theme.css");
      await symlink(outside, link);
      expect(() => readSourceIfExists(link, root)).toThrow(DekError);
      try {
        readSourceIfExists(link, root);
      } catch (error) {
        expect((error as DekError).path).toBe(link);
        expect((error as DekError).message).toContain("leads outside");
        expect((error as DekError).hint).toContain("copy");
      }
    });
  });
});

describe("writeInside", () => {
  test("creates the folders and the file", async () => {
    await withProject(async (root) => {
      const path = join(root, ".dek", "server.json");
      writeInside(path, "{}", root, { mode: 0o600 });
      expect(await readFile(path, "utf8")).toBe("{}");
      expect(statSync(path).mode & 0o777).toBe(0o600);
    });
  });

  test("keeps the mode of the file it replaces, as a write in place does", async () => {
    await withProject(async (root) => {
      const path = join(root, "dek.toml");
      await writeFile(path, "old");
      await chmod(path, 0o600);
      writeInside(path, "new", root);
      expect(await readFile(path, "utf8")).toBe("new");
      expect(statSync(path).mode & 0o777).toBe(0o600);
      // A mode passed in still wins, as the dev server's lock file needs.
      writeInside(path, "newer", root, { mode: 0o640 });
      expect(statSync(path).mode & 0o777).toBe(0o640);
    });
  });

  test("refuses to write through a link out of the project, leaving its target alone", async () => {
    await withProject(async (root, outside) => {
      await mkdir(join(root, ".dek"));
      const link = join(root, ".dek", "schema.css");
      await symlink(outside, link);
      expect(() => writeInside(link, "{}", root)).toThrow(DekError);
      expect(readFileSync(outside, "utf8")).toBe("SECRET");
    });
  });

  test("writes through a link that stays in the project, as CLAUDE.md -> AGENTS.md", async () => {
    await withProject(async (root) => {
      await writeFile(join(root, "AGENTS.md"), "old");
      await symlink("AGENTS.md", join(root, "CLAUDE.md"));
      writeInside(join(root, "CLAUDE.md"), "new", root);
      expect(lstatSync(join(root, "CLAUDE.md")).isSymbolicLink()).toBe(true);
      expect(await readFile(join(root, "AGENTS.md"), "utf8")).toBe("new");
    });
  });

  test("replaces a dangling link instead of creating wherever it points", async () => {
    await withProject(async (root, outside) => {
      const target = join(outside, "..", "created.html");
      const link = join(root, "decks", "talk", "talk.html");
      await symlink(target, link);
      writeInside(link, "<html>", root);
      expect(lstatSync(link).isFile()).toBe(true);
      expect(() => statSync(target)).toThrow();
    });
  });
});

describe("createInside", () => {
  test("creates the folders and the file, with its mode", async () => {
    await withProject(async (root) => {
      const path = join(root, ".dek", "servers", "talk.json");
      expect(createInside(path, "{}", root, { mode: 0o600 })).toBe(true);
      expect(await readFile(path, "utf8")).toBe("{}");
      expect(statSync(path).mode & 0o777).toBe(0o600);
      expect(readdirSync(join(root, ".dek", "servers"))).toEqual(["talk.json"]);
    });
  });

  test("leaves what is there, and says it wrote nothing", async () => {
    await withProject(async (root) => {
      const path = join(root, "dek.toml");
      await writeFile(path, "first");
      expect(createInside(path, "second", root)).toBe(false);
      expect(await readFile(path, "utf8")).toBe("first");
      expect(readdirSync(root).sort()).toEqual(["decks", "dek.toml"]);
    });
  });

  test("takes a link for something there, and writes neither it nor where it points", async () => {
    await withProject(async (root, outside) => {
      await mkdir(join(root, ".dek"));
      const link = join(root, ".dek", "schema.css");
      await symlink(outside, link);
      expect(createInside(link, "{}", root)).toBe(false);
      expect(lstatSync(link).isSymbolicLink()).toBe(true);
      expect(readFileSync(outside, "utf8")).toBe("SECRET");
    });
  });

  // exFAT and FAT32, as on a memory stick, give a file one name only.
  test("still takes the name only where none is on a disk that links no file", async () => {
    await withProject(async (root) => {
      const noLinks = () => {
        throw Object.assign(new Error("operation not supported"), { code: "ENOTSUP" });
      };
      const path = join(root, ".dek", "server.json");
      expect(createInside(path, "first", root, { mode: 0o600, link: noLinks })).toBe(true);
      expect(createInside(path, "second", root, { link: noLinks })).toBe(false);
      expect(await readFile(path, "utf8")).toBe("first");
      expect(statSync(path).mode & 0o777).toBe(0o600);
      expect(readdirSync(join(root, ".dek"))).toEqual(["server.json"]);
    });
  });

  test("refuses a folder that leads out of the project", async () => {
    await withProject(async (root, outside) => {
      await symlink(join(outside, ".."), join(root, ".dek"));
      expect(() => createInside(join(root, ".dek", "server.json"), "{}", root)).toThrow(DekError);
    });
  });
});

describe("outputPath", () => {
  test("gives a path a browser or ffmpeg can write to without following a link", async () => {
    await withProject(async (root, outside) => {
      const link = join(root, "decks", "talk", "talk.pdf");
      await symlink(join(outside, "..", "gone.pdf"), link);
      const path = outputPath(link, root);
      expect(path).toBe(link);
      expect(() => lstatSync(link)).toThrow();
    });
  });
});

describe("removeInside", () => {
  test("removes a file in the project", async () => {
    await withProject(async (root) => {
      const path = join(root, "decks", "talk", "x.png");
      await writeFile(path, "x");
      removeInside(path, root);
      expect(() => statSync(path)).toThrow();
    });
  });

  test("never reaches through a linked folder to delete outside the project", async () => {
    await withProject(async (root, outside) => {
      await symlink(join(outside, ".."), join(root, "refs"));
      expect(() => removeInside(join(root, "refs", "secret.css"), root)).toThrow(DekError);
      expect(readFileSync(outside, "utf8")).toBe("SECRET");
    });
  });

  test("removes a link itself, never what it points at", async () => {
    await withProject(async (root, outside) => {
      const link = join(root, "decks", "talk", "x.css");
      await symlink(outside, link);
      removeInside(link, root, { recursive: true });
      expect(() => lstatSync(link)).toThrow();
      expect(readFileSync(outside, "utf8")).toBe("SECRET");
    });
  });
});

describe("whileHolding", () => {
  test("loses no change when several processes change one file at once", async () => {
    await withTempDir(async (root) => {
      const counter = join(import.meta.dir, "..", "helpers", "fake-counter.ts");
      const writers = Array.from({ length: 6 }, () =>
        Bun.spawn(["bun", counter, root, "40"], { stdout: "ignore", stderr: "inherit" }),
      );
      expect(await Promise.all(writers.map((writer) => writer.exited))).toEqual([0, 0, 0, 0, 0, 0]);
      expect(JSON.parse(await readFile(join(root, ".dek", "count.json"), "utf8"))).toEqual({
        count: 240,
      });
      expect(readdirSync(join(root, ".dek"))).toEqual(["count.json"]);
    });
  }, 60_000);

  test("takes over from a holder that died, and gives up on one that still runs", async () => {
    await withTempDir(async (root) => {
      const path = join(root, ".dek", "marks.json");
      await mkdir(join(root, ".dek"));
      const gone = Bun.spawn(["true"]);
      await gone.exited;
      await writeFile(`${path}.writing`, `${gone.pid}\n`);
      expect(whileHolding(path, root, () => "changed")).toBe("changed");
      expect(readdirSync(join(root, ".dek"))).toEqual([]);

      // This process holds it, as a server in the middle of a change would.
      await writeFile(`${path}.writing`, `${process.pid}\n`);
      expect(() => whileHolding(path, root, () => "changed", { tries: 3 })).toThrow(
        ".dek/marks.json.writing says another dekc is writing this file",
      );
      expect(readFileSync(`${path}.writing`, "utf8")).toBe(`${process.pid}\n`);
    });
  });

  test("lets go when the change throws", async () => {
    await withTempDir(async (root) => {
      const path = join(root, ".dek", "marks.json");
      expect(() =>
        whileHolding(path, root, () => {
          throw new Error("the file does not read");
        }),
      ).toThrow("the file does not read");
      expect(readdirSync(join(root, ".dek"))).toEqual([]);
    });
  });
});

describe("writtenBeside", () => {
  test("listens for dek's exit once, however many files come and go", async () => {
    await withTempDir(async (dir) => {
      const before = process.listenerCount("exit");
      for (let i = 0; i < 5; i += 1) {
        writtenBeside(join(dir, `talk-${i}.mp4`)).drop();
      }
      expect(process.listenerCount("exit")).toBeLessThanOrEqual(before + 1);
    });
  });

  test("gives a new name beside the file with its extension, and puts the whole file in its place", async () => {
    await withTempDir(async (dir) => {
      const path = join(dir, "talk.mp4");
      await writeFile(path, "before");
      await chmod(path, 0o600);
      const out = writtenBeside(path);
      expect(out.temp).toMatch(/\/\.talk\.[0-9a-f]{8}\.tmp\.mp4$/);
      await writeFile(out.temp, "after");
      expect(await readFile(path, "utf8")).toBe("before");
      out.keep();
      expect(await readFile(path, "utf8")).toBe("after");
      expect(statSync(path).mode & 0o777).toBe(0o600);
      expect(readdirSync(dir)).toEqual(["talk.mp4"]);
    });
  });

  test("drops what was written, and leaves the file that was there", async () => {
    await withTempDir(async (dir) => {
      const path = join(dir, "talk.mp4");
      await writeFile(path, "before");
      const out = writtenBeside(path);
      await writeFile(out.temp, "half");
      out.drop();
      expect(await readFile(path, "utf8")).toBe("before");
      expect(readdirSync(dir)).toEqual(["talk.mp4"]);
    });
  });

  test("is removed when dek exits before it is kept or dropped", async () => {
    await withTempDir(async (dir) => {
      const script = join(dir, "exit.ts");
      const safeFs = join(import.meta.dir, "..", "..", "src", "core", "safe-fs.ts");
      await writeFile(
        script,
        `import { writeFileSync } from "node:fs";
import { removeAtExit, writtenBeside } from ${JSON.stringify(safeFs)};
const out = writtenBeside(${JSON.stringify(join(dir, "talk.mp4"))});
writeFileSync(out.temp, "half");
const forget = removeAtExit(${JSON.stringify(join(dir, "kept"))});
writeFileSync(${JSON.stringify(join(dir, "kept"))}, "kept");
forget();
process.exit(143);
`,
      );
      const run = Bun.spawn(["bun", script], { stdout: "ignore", stderr: "inherit" });
      expect(await run.exited).toBe(143);
      expect(readdirSync(dir).sort()).toEqual(["exit.ts", "kept"]);
    });
  });
});
