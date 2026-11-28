import { describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { playwrightResolved } from "../../src/core/playwright.ts";
import { DEFAULT_LEAD_MS, type Timeline } from "../../src/core/timeline.ts";
import { ffmpegResolved, muxVideo } from "../../src/video/mux.ts";
import {
  defaultVideoRunner,
  frameStops,
  holdMs,
  parseVideoResponse,
  planCapture,
  type VideoFrame,
} from "../../src/video/recorder.ts";
import { encodeWav, parseWav, silentWav, sliceWav } from "../../src/voice/wav.ts";
import { BROWSER_TEST_MS } from "../helpers/browser.ts";
import { withEnv } from "../helpers/env.ts";
import { withTempDir } from "../helpers/fs.ts";
import { captureHoldFrames } from "../helpers/video.ts";
import { WAIT_MS } from "../helpers/wait.ts";

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

const timeline: Timeline = {
  audio: "a.wav",
  durationMs: 2000,
  beats: [
    {
      position: { slideIndex: 0, beatIndex: 0 },
      start: 0,
      end: 1000,
      sentences: [{ text: "a", kana: "ア", start: 0, end: 1000 }],
    },
    {
      position: { slideIndex: 1, beatIndex: 0 },
      start: 1700,
      end: 2000,
      sentences: [{ text: "b", kana: "イ", start: 1700, end: 2000 }],
    },
  ],
};

describe("planCapture", () => {
  test("plans one go per beat, each shown until the next", () => {
    expect(planCapture(timeline)).toEqual([
      {
        at: 0,
        position: { slideIndex: 0, beatIndex: 0 },
        durationMs: 1700 - DEFAULT_LEAD_MS,
      },
      {
        at: 1700 - DEFAULT_LEAD_MS,
        position: { slideIndex: 1, beatIndex: 0 },
        durationMs: 2000 - (1700 - DEFAULT_LEAD_MS),
      },
    ]);
  });

  test("leads each go by the shared lead-in, like rehearse", () => {
    expect(planCapture(timeline).map((go) => go.at)).toEqual([0, 1700 - DEFAULT_LEAD_MS]);
  });

  test("the first span starts at zero even when the first beat is silent lead", () => {
    const late: Timeline = {
      ...timeline,
      beats: timeline.beats.map((beat, index) => (index === 0 ? { ...beat, start: 500 } : beat)),
    };
    const total = planCapture(late).reduce((sum, go) => sum + go.durationMs, 0);
    expect(total).toBe(2000);
  });

  test("a lead longer than the beat before it keeps the gos in order", () => {
    const early: Timeline = {
      ...timeline,
      beats: [
        ...timeline.beats.slice(0, 1),
        { position: { slideIndex: 1, beatIndex: 0 }, start: 1000, end: 1200, sentences: [] },
        {
          position: { slideIndex: 2, beatIndex: 0 },
          start: 1700,
          end: 2000,
          sentences: [],
          lead: 1500,
        },
      ],
    };
    const at = planCapture(early).map((go) => go.at);
    expect(at).toEqual([0, 1000 - DEFAULT_LEAD_MS, 1000 - DEFAULT_LEAD_MS]);
  });
});

describe("frameStops", () => {
  test("splits the animation into fps-sized stops ending at the full duration", () => {
    expect(frameStops(300, 10)).toEqual([100, 200, 300]);
  });
  test("never returns fewer than one stop for a non-zero animation", () => {
    expect(frameStops(20, 10)).toEqual([20]);
  });
  test("returns no stops for a zero-length animation", () => {
    expect(frameStops(0, 30)).toEqual([]);
  });
  test("rounds to whole frames and spreads the remainder evenly", () => {
    const stops = frameStops(333, 10);
    expect(stops).toHaveLength(3);
    expect(stops.at(-1)).toBe(333);
  });
});

describe("holdMs", () => {
  test("is the beat minus the animation, never below one millisecond", () => {
    expect(holdMs(2000, 300)).toBe(1700);
    expect(holdMs(200, 300)).toBe(1);
  });
});

describe("frame durations", () => {
  test("animation stops plus hold add up to the beat", () => {
    const stops = frameStops(300, 10);
    const durations = stops.map((t, i) => t - (stops[i - 1] ?? 0));
    expect(durations.reduce((a, b) => a + b, 0) + holdMs(2000, 300)).toBe(2000);
  });
});

describe("captureHoldFrames", () => {
  test("writes one hold PNG per beat", async () => {
    await withTempDir(async (dir) => {
      const captured = captureHoldFrames({
        html: "<html></html>",
        timeline,
        fps: 30,
        viewport: { width: 1280, height: 720 },
        outDir: dir,
      });
      expect(captured.frames).toHaveLength(2);
      expect(captured.frames[0]?.durationMs).toBe(1700 - DEFAULT_LEAD_MS);
      expect(captured.frames.reduce((sum, frame) => sum + frame.durationMs, 0)).toBe(
        timeline.durationMs,
      );
    });
  });
});

describe("parseVideoResponse", () => {
  test("keeps the frames, each a path and how long it shows", () => {
    const frames: VideoFrame[] = [
      { path: "/f/0.png", durationMs: 33.3, kind: "animation" },
      { path: "/f/1.png", durationMs: 900, kind: "hold" },
      { path: "/f/2.png", durationMs: 100 },
    ];
    expect(parseVideoResponse(JSON.stringify({ frames, strategy: "old", gos: [] }))).toEqual({
      frames,
    });
  });

  test("answers null to frames that are not what the worker promised", () => {
    const parse = (frames: unknown) => parseVideoResponse(JSON.stringify({ frames }));
    expect(parse(undefined)).toBeNull();
    expect(parse([{ path: "/f.png" }])).toBeNull();
    expect(parse([{ path: 3, durationMs: 1 }])).toBeNull();
    expect(parse([{ path: "/f.png", durationMs: "1" }])).toBeNull();
    expect(parse([{ path: "/f.png", durationMs: 1, kind: "still" }])).toBeNull();
    expect(parseVideoResponse("null")).toBeNull();
    expect(parseVideoResponse("not json")).toBeNull();
  });
});

describe("fake video worker", () => {
  test("writes one hold screenshot per beat", async () => {
    await withTempDir(async (dir) => {
      const fake = join(import.meta.dir, "../helpers/fake-video.ts");
      const proc = Bun.spawn(["bun", "--no-install", fake], {
        stdin: "pipe",
        stdout: "pipe",
        stderr: "pipe",
      });
      proc.stdin.write(
        JSON.stringify({
          html: "<html></html>",
          timeline,
          fps: 10,
          viewport: { width: 1, height: 1 },
          outDir: dir,
        }),
      );
      await proc.stdin.end();
      const [out, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
      expect(code).toBe(0);
      expect(parseVideoResponse(out)?.frames).toHaveLength(2);
    });
  });
});

describe("video worker", () => {
  // The worker launches Chromium before it fails.
  test(
    "reports a failure as one line on stderr and exits 2, like the Playwright worker",
    async () => {
      if (!playwrightResolved()) {
        return;
      }
      await withTempDir(async (dir) => {
        const file = join(dir, "not-a-dir");
        writeFileSync(file, "");
        const worker = join(import.meta.dir, "../../src/video/worker.ts");
        const proc = Bun.spawn(["bun", "--no-install", worker], {
          stdin: "pipe",
          stdout: "pipe",
          stderr: "pipe",
        });
        // As dek asks it, so a Chromium that cannot start its sandbox still reaches the failure.
        proc.stdin.write(
          JSON.stringify({
            html: "<html></html>",
            timeline,
            fps: 10,
            viewport: { width: 1, height: 1 },
            outDir: join(file, "frames"),
            sandbox: "preferred",
          }),
        );
        await proc.stdin.end();
        const [err, code] = await Promise.all([new Response(proc.stderr).text(), proc.exited]);
        expect(code).toBe(2);
        expect(err.trim().split("\n")).toHaveLength(1);
        expect(err).toContain("ENOTDIR");
      });
    },
    BROWSER_TEST_MS,
  );
});

describe("sliceWav", () => {
  test("keeps only the requested PCM window", () => {
    const pcm = Buffer.alloc(20);
    for (let i = 0; i < 10; i++) {
      pcm.writeInt16LE(i + 1, i * 2);
    }
    const wav = encodeWav({ sampleRate: 1000, channels: 1, bitsPerSample: 16, pcm });
    const sliced = parseWav(sliceWav(wav, 3, 4));
    expect(sliced.pcm.length).toBe(8);
    expect(sliced.pcm.readInt16LE(0)).toBe(4);
    expect(sliced.pcm.readInt16LE(2)).toBe(5);
    expect(sliced.pcm.readInt16LE(4)).toBe(6);
    expect(sliced.pcm.readInt16LE(6)).toBe(7);
  });
});

describe("defaultVideoRunner", () => {
  test.serial("throws when Playwright is missing and DEK_VIDEO is unset", async () => {
    await withTempDir(async (dir) => {
      const previous = process.env.DEK_VIDEO;
      delete process.env.DEK_VIDEO;
      try {
        if (playwrightResolved()) {
          return;
        }
        await expect(
          defaultVideoRunner({
            html: "<html></html>",
            timeline,
            fps: 30,
            viewport: { width: 1, height: 1 },
            outDir: dir,
          }),
        ).rejects.toMatchObject({
          name: "DekError",
          message: "video capture failed",
        });
      } finally {
        if (previous === undefined) {
          delete process.env.DEK_VIDEO;
        } else {
          process.env.DEK_VIDEO = previous;
        }
      }
    });
  });

  test.serial(
    "fails when the worker runs past timeoutMs, so a hung browser cannot hang dek",
    async () => {
      await withTempDir(async (dir) => {
        const previous = process.env.DEK_VIDEO;
        process.env.DEK_VIDEO = join(import.meta.dir, "../helpers/fake-video-slow.ts");
        try {
          await expect(
            defaultVideoRunner(
              {
                html: "<html></html>",
                timeline,
                fps: 30,
                viewport: { width: 1, height: 1 },
                outDir: dir,
              },
              { timeoutMs: 20 },
            ),
          ).rejects.toMatchObject({
            name: "DekError",
            message: "video capture failed",
            hint: expect.stringContaining("did not finish"),
          });
        } finally {
          if (previous === undefined) {
            delete process.env.DEK_VIDEO;
          } else {
            process.env.DEK_VIDEO = previous;
          }
        }
      });
    },
  );

  test.serial("throws when the worker exits non-zero", async () => {
    await withTempDir(async (dir) => {
      const previous = process.env.DEK_VIDEO;
      process.env.DEK_VIDEO = join(import.meta.dir, "../helpers/fake-video-fail.ts");
      try {
        await expect(
          defaultVideoRunner({
            html: "<html></html>",
            timeline,
            fps: 30,
            viewport: { width: 1, height: 1 },
            outDir: dir,
          }),
        ).rejects.toMatchObject({
          name: "DekError",
          message: "video capture failed",
        });
      } finally {
        if (previous === undefined) {
          delete process.env.DEK_VIDEO;
        } else {
          process.env.DEK_VIDEO = previous;
        }
      }
    });
  });
});

describe("muxVideo", () => {
  test.serial("muxes two PNGs and a short wav when ffmpeg is on PATH", async () => {
    if (!ffmpegResolved()) {
      return;
    }
    await withTempDir(async (dir) => {
      const a = join(dir, "a.png");
      const b = join(dir, "b.png");
      writeFileSync(a, PNG);
      writeFileSync(b, PNG);
      const wav = join(dir, "audio.wav");
      writeFileSync(wav, silentWav(200));
      const out = join(dir, "out.mp4");
      const tmp = ownTmpdir(dir);
      await withEnv({ TMPDIR: tmp }, () =>
        muxVideo({
          frames: [
            { path: a, durationMs: 100 },
            { path: b, durationMs: 100 },
          ],
          audioPath: wav,
          outPath: out,
        }),
      );
      expect(await Bun.file(out).exists()).toBe(true);
      expect((await Bun.file(out).arrayBuffer()).byteLength).toBeGreaterThan(32);
      expect(readdirSync(tmp)).toEqual([]);
    });
  });

  test.serial("resolves when ffmpeg writes a megabyte of stderr", async () => {
    await withTempDir(async (dir) => {
      const a = join(dir, "a.png");
      writeFileSync(a, PNG);
      const wav = join(dir, "audio.wav");
      writeFileSync(wav, silentWav(200));
      const out = join(dir, "out.mp4");
      const previous = process.env.DEK_FFMPEG;
      process.env.DEK_FFMPEG = join(import.meta.dir, "../helpers/fake-noisy.ts");
      try {
        // A full stderr pipe would hang for good; the bound only has to beat the test timeout.
        await Promise.race([
          muxVideo({
            frames: [{ path: a, durationMs: 100 }],
            audioPath: wav,
            outPath: out,
          }),
          new Promise<never>((_, reject) => {
            setTimeout(() => reject(new Error("hung")), WAIT_MS);
          }),
        ]);
        expect(await Bun.file(out).exists()).toBe(true);
      } finally {
        if (previous === undefined) {
          delete process.env.DEK_FFMPEG;
        } else {
          process.env.DEK_FFMPEG = previous;
        }
      }
    });
  });

  test.serial(
    "gives up on an ffmpeg on PATH that never answers -version, even one that ignores SIGTERM",
    async () => {
      await withTempDir(async (bin) => {
        // It ends on its own after 15s, so a probe that waits does not hang the suite.
        const ffmpeg = join(bin, "ffmpeg");
        writeFileSync(
          ffmpeg,
          "#!/bin/sh\ntrap '' TERM\ni=0\nwhile [ $i -lt 15 ]; do sleep 1; i=$((i+1)); done\n",
        );
        chmodSync(ffmpeg, 0o755);
        const started = Date.now();
        let error: unknown;
        await withEnv({ DEK_FFMPEG: undefined, PATH: `${bin}:${process.env.PATH}` }, async () => {
          try {
            ffmpegResolved(500);
          } catch (caught) {
            error = caught;
          }
        });
        expect(error).toMatchObject({
          name: "DekError",
          message: expect.stringContaining("did not answer"),
          hint: expect.stringContaining("DEK_FFMPEG"),
        });
        expect(Date.now() - started).toBeLessThan(5000);
      });
    },
  );

  test.serial(
    "stops an ffmpeg that runs past timeoutMs, so a hung encode cannot hang dek",
    async () => {
      await withTempDir(async (dir) => {
        const a = join(dir, "a.png");
        writeFileSync(a, PNG);
        // The fake outlasts the test's timeout, so only stopping it settles this in time.
        await withEnv(
          { DEK_FFMPEG: join(import.meta.dir, "../helpers/fake-ffmpeg-slow.ts") },
          async () => {
            await expect(
              muxVideo({
                frames: [{ path: a, durationMs: 100 }],
                audioPath: join(dir, "audio.wav"),
                outPath: join(dir, "out.mp4"),
                timeoutMs: 50,
              }),
            ).rejects.toMatchObject({
              name: "DekError",
              message: "ffmpeg failed",
              hint: expect.stringContaining("did not finish"),
            });
          },
        );
      });
    },
  );

  test.serial("leaves the video that was there when ffmpeg fails halfway", async () => {
    await withTempDir(async (dir) => {
      const a = join(dir, "a.png");
      writeFileSync(a, PNG);
      const out = join(dir, "out.mp4");
      writeFileSync(out, "the video before");
      await withEnv(
        { DEK_FFMPEG: join(import.meta.dir, "../helpers/fake-ffmpeg-partial.ts") },
        async () => {
          await expect(
            muxVideo({
              frames: [{ path: a, durationMs: 100 }],
              audioPath: join(dir, "audio.wav"),
              outPath: out,
            }),
          ).rejects.toMatchObject({ name: "DekError", message: "ffmpeg failed" });
        },
      );
      expect(readFileSync(out, "utf8")).toBe("the video before");
      expect(readdirSync(dir).sort()).toEqual(["a.png", "out.mp4"]);
    });
  });

  test.serial(
    "puts the whole video in place of the one before, and leaves nothing beside it",
    async () => {
      await withTempDir(async (dir) => {
        const a = join(dir, "a.png");
        writeFileSync(a, PNG);
        const out = join(dir, "out.mp4");
        writeFileSync(out, "the video before");
        await withEnv({ DEK_FFMPEG: join(import.meta.dir, "../helpers/fake-noisy.ts") }, () =>
          muxVideo({
            frames: [{ path: a, durationMs: 100 }],
            audioPath: join(dir, "audio.wav"),
            outPath: out,
          }),
        );
        expect(readFileSync(out, "utf8")).toBe("ok");
        expect(readdirSync(dir).sort()).toEqual(["a.png", "out.mp4"]);
      });
    },
  );

  test.serial("removes the temp dir when ffmpeg fails", async () => {
    if (!ffmpegResolved()) {
      return;
    }
    await withTempDir(async (dir) => {
      const wav = join(dir, "audio.wav");
      writeFileSync(wav, silentWav(200));
      const tmp = ownTmpdir(dir);
      await expect(
        withEnv({ TMPDIR: tmp }, () =>
          muxVideo({
            frames: [{ path: join(dir, "missing.png"), durationMs: 100 }],
            audioPath: wav,
            outPath: join(dir, "out.mp4"),
          }),
        ),
      ).rejects.toMatchObject({ name: "DekError" });
      expect(readdirSync(tmp)).toEqual([]);
    });
  });
});

/**
 * A temp directory muxVideo's own goes in, so a leftover is this call's: the system one is shared
 * with every test process, and under --parallel another's mux dir can be there mid-check.
 */
function ownTmpdir(dir: string): string {
  const tmp = join(dir, "tmp");
  mkdirSync(tmp);
  return tmp;
}
