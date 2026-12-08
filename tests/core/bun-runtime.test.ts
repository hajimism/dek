import { describe, expect, test } from "bun:test";
import { spawn } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "..", "..");
const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as {
  engines: { bun: string };
  dependencies: Record<string, string>;
};
const engine = manifest.engines.bun;
const floor = engine.replace(/^>=\s*/, "");

type WorkflowJob = {
  strategy?: { matrix?: Record<string, unknown> };
  steps?: { uses?: string; with?: { "bun-version"?: string } }[];
};

describe("the Bun dek runs on", () => {
  test("is one package.json allows", () => {
    expect({ bun: Bun.version, satisfies: Bun.semver.satisfies(Bun.version, engine) }).toEqual({
      bun: Bun.version,
      satisfies: true,
    });
  });

  test("is checked at its oldest in every workflow", () => {
    const dir = join(root, ".github", "workflows");
    expect(engine).toMatch(/^>=\d+\.\d+\.\d+$/);
    const matrixJobs: string[] = [];
    const pinnedJobs: string[] = [];
    for (const name of readdirSync(dir).filter((name) => /\.ya?ml$/.test(name))) {
      const { jobs } = Bun.YAML.parse(readFileSync(join(dir, name), "utf8")) as {
        jobs: Record<string, WorkflowJob>;
      };
      for (const [id, job] of Object.entries(jobs)) {
        const location = `${name}:${id}`;
        for (const step of job.steps ?? []) {
          if (!step.uses?.toLowerCase().startsWith("oven-sh/setup-bun@")) continue;
          const version = step.with?.["bun-version"];
          const axis = version?.match(/^\$\{\{\s*matrix\.([\w-]+)\s*\}\}$/)?.[1];
          if (axis) {
            expect(job.strategy?.matrix?.[axis], location).toEqual(expect.arrayContaining([floor]));
            matrixJobs.push(location);
          } else {
            expect(version, location).toBe(floor);
            pinnedJobs.push(location);
          }
        }
      }
    }
    expect(matrixJobs).toContain("ci.yml:check");
    expect(pinnedJobs).toContain("pages.yml:build");
  });

  // Each runtime dependency runs with the user's permissions, is installed with no wait for a
  // hijacked release to be found, and has to be trusted again at each bump. Small code written
  // or generated here, such as an entity table or the BudouX model, takes the place of another.
  test("has zod as dek's one runtime dependency", () => {
    expect(Object.keys(manifest.dependencies)).toEqual(["zod"]);
  });

  // Before 1.4.0, node:child_process closed a child's pipes past stdio[2] again when the finished
  // ChildProcess was collected, taking down whatever held the fd numbers by then. Playwright talks
  // to Chromium over stdio[3] and stdio[4], so a browser test closed dev servers' sockets in
  // whichever test ran next: ECONNRESET, ConnectionRefused. The floor is 1.4.3: through
  // 1.4.2, Bun.spawnSync can lose the child exit and never return.
  // A full collection crawls on a loaded machine: 0.4s alone, past 20s with every core busy.
  test("closes a finished child's extra stdio pipe once", async () => {
    const runChild = async (): Promise<void> => {
      const child = spawn("/bin/sh", ["-c", "exit 0"], {
        stdio: ["ignore", "ignore", "ignore", "pipe"],
      });
      await new Promise((resolve) => child.once("close", resolve));
    };
    // The newest child can stay reachable from the stack; the older ones are collected.
    for (let i = 0; i < 5; i++) {
      await runChild();
    }
    const servers = Array.from({ length: 16 }, () =>
      Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("ok") }),
    );
    const ports = servers.map((server) => server.port);
    try {
      for (let i = 0; i < 3; i++) {
        Bun.gc(true);
        await Bun.sleep(30);
      }
      // A server whose socket was closed under it reports port -1.
      expect(servers.map((server) => server.port)).toEqual(ports);
    } finally {
      for (const server of servers) {
        server.stop(true);
      }
    }
  }, 60_000);
});
