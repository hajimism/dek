import { describe, expect, test } from "bun:test";
import { DekError } from "../../src/core/error.ts";
import {
  engineBaseUrl,
  engineMissingError,
  engineNameForUrl,
  engineSetupHint,
  fetchAudioQuery,
  fetchSpeakers,
  fetchSynthesis,
  resolveStyleId,
} from "../../src/voice/engine.ts";
import { startFakeVoicevox } from "../helpers/fake-voicevox.ts";

const speakers = [
  {
    name: "ずんだもん",
    styles: [
      { name: "ノーマル", id: 3 },
      { name: "あまあま", id: 1 },
    ],
  },
];

describe("engineBaseUrl", () => {
  test.serial("maps engine names and host:port overrides", () => {
    const previous = process.env.DEK_VOICE_URL;
    delete process.env.DEK_VOICE_URL;
    try {
      expect(engineBaseUrl("aivis")).toBe("http://127.0.0.1:10101");
      expect(engineBaseUrl("voicevox:9")).toBe("http://127.0.0.1:9");
      expect(engineBaseUrl("http://127.0.0.1:50021/")).toBe("http://127.0.0.1:50021");
    } finally {
      if (previous === undefined) {
        delete process.env.DEK_VOICE_URL;
      } else {
        process.env.DEK_VOICE_URL = previous;
      }
    }
  });

  test.serial("DEK_VOICE_URL wins over the engine name", () => {
    const previous = process.env.DEK_VOICE_URL;
    process.env.DEK_VOICE_URL = "http://127.0.0.1:9999/";
    try {
      expect(engineBaseUrl("aivis")).toBe("http://127.0.0.1:9999");
    } finally {
      if (previous === undefined) {
        delete process.env.DEK_VOICE_URL;
      } else {
        process.env.DEK_VOICE_URL = previous;
      }
    }
  });
});

describe("engineSetupHint", () => {
  test("points VOICEVOX users at the download page and the Docker image", () => {
    const hint = engineSetupHint("voicevox");
    expect(hint).toContain("https://voicevox.hiroshiba.jp/");
    expect(hint).toContain(
      "docker run --rm -p 127.0.0.1:50021:50021 voicevox/voicevox_engine:cpu-latest",
    );
    expect(hint).toContain("DEK_VOICE_URL");
  });

  test("points AivisSpeech users at its page and image on port 10101", () => {
    const hint = engineSetupHint("aivis:10101");
    expect(hint).toContain("https://aivis-project.com/");
    expect(hint).toContain("ghcr.io/aivis-project/aivisspeech-engine:cpu-latest");
    expect(hint).toContain("10101");
  });

  test("links COEIROINK and SHAREVOX without a Docker command", () => {
    expect(engineSetupHint("coeiroink")).toContain("https://coeiroink.com/");
    expect(engineSetupHint("coeiroink")).not.toContain("docker");
    expect(engineSetupHint("sharevox")).toContain("https://www.sharevox.app/");
  });

  test("falls back to the URL for custom engines", () => {
    const hint = engineSetupHint("http://10.0.0.5:50021");
    expect(hint).toContain("http://10.0.0.5:50021");
    expect(hint).not.toContain("docker");
  });
});

describe("engineNameForUrl", () => {
  test("recovers the engine name from a well-known port", () => {
    expect(engineNameForUrl("http://127.0.0.1:10101")).toBe("aivis");
    expect(engineNameForUrl("http://127.0.0.1:50021/")).toBe("voicevox");
    expect(engineNameForUrl("http://127.0.0.1:9")).toBeUndefined();
  });
});

describe("engineMissingError", () => {
  test("names the engine, the URL, and the setup hint", () => {
    const error = engineMissingError("voicevox", "http://127.0.0.1:50021");
    expect(error).toBeInstanceOf(DekError);
    expect(error.message).toBe("voicevox was not found at http://127.0.0.1:50021");
    expect(error.hint).toContain("https://voicevox.hiroshiba.jp/");
  });
});

const query = {
  accent_phrases: [],
  speedScale: 1,
  prePhonemeLength: 0,
  postPhonemeLength: 0,
  outputSamplingRate: 24000,
};

describe("an engine that never answers", () => {
  test("times out on /speakers with a hint, not as a missing engine", async () => {
    const fake = await startFakeVoicevox();
    fake.hang = "/speakers";
    try {
      await expect(fetchSpeakers(fake.url, { timeoutMs: 50 })).rejects.toMatchObject({
        name: "DekError",
        message: "voice engine did not answer /speakers within 0.05s",
        hint: expect.stringContaining("restart"),
      });
    } finally {
      await fake.close();
    }
  });

  test("times out on /synthesis, before the answer or part way through it", async () => {
    for (const stuck of ["hang", "stall"] as const) {
      const fake = await startFakeVoicevox();
      fake[stuck] = "/synthesis";
      try {
        await expect(fetchSynthesis(fake.url, query, 3, { timeoutMs: 50 })).rejects.toMatchObject({
          name: "DekError",
          message: "voice engine did not answer /synthesis within 0.05s",
        });
      } finally {
        await fake.close();
      }
    }
  });
});

describe("resolveStyleId", () => {
  test("resolves speaker/style and defaults to the first style", () => {
    expect(resolveStyleId(speakers, "ずんだもん/あまあま")).toBe(1);
    expect(resolveStyleId(speakers, "ずんだもん")).toBe(3);
  });

  test("throws DekError with a hint when the speaker is missing", () => {
    try {
      resolveStyleId(speakers, "missing/ノーマル");
      throw new Error("expected resolveStyleId to fail");
    } catch (error) {
      expect(error).toBeInstanceOf(DekError);
      expect((error as DekError).message).toContain("missing");
      expect((error as DekError).hint).toContain("dekc voice speakers");
    }
  });
});

describe("an engine that answers something else", () => {
  /** An engine that answers every path as `answer` says. */
  async function withEngine(
    answer: (path: string) => Response,
    fn: (url: string) => Promise<void>,
  ): Promise<void> {
    const server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: (request) => answer(new URL(request.url).pathname),
    });
    try {
      await fn(`http://127.0.0.1:${server.port}`);
    } finally {
      await server.stop(true);
    }
  }

  test("says which part of the answer it cannot read, in place of a TypeError later", async () => {
    await withEngine(
      (path) =>
        path === "/speakers"
          ? Response.json({ detail: "not an engine" })
          : Response.json({ accent_phrases: [], speedScale: "fast" }),
      async (url) => {
        await expect(fetchSpeakers(url)).rejects.toMatchObject({
          name: "DekError",
          message: expect.stringContaining("voice engine answered /speakers with what dek does"),
          hint: expect.stringContaining("VOICEVOX"),
        });
        await expect(fetchAudioQuery(url, "こんにちは", 3)).rejects.toMatchObject({
          name: "DekError",
          message: expect.stringContaining("speedScale"),
        });
      },
    );
    await withEngine(
      () => new Response("<html>a login page</html>"),
      async (url) => {
        await expect(fetchSpeakers(url)).rejects.toMatchObject({
          name: "DekError",
          message: expect.stringContaining("voice engine answered /speakers"),
        });
      },
    );
  });

  test("keeps what the engine said beyond what dek reads, to send back whole", async () => {
    const fake = await startFakeVoicevox();
    try {
      const read = await fetchAudioQuery(fake.url, "こんにちは", 3);
      expect(read).toMatchObject({
        pitchScale: 0,
        outputStereo: false,
        accent_phrases: [{ accent: 1, is_interrogative: false }],
      });
    } finally {
      await fake.close();
    }
  });

  test("does not follow the engine elsewhere", async () => {
    let followed = false;
    await withEngine(
      (path) => {
        if (path === "/elsewhere") {
          followed = true;
          return Response.json([]);
        }
        return new Response(null, { status: 307, headers: { location: "/elsewhere" } });
      },
      async (url) => {
        await expect(fetchSpeakers(url)).rejects.toMatchObject({
          name: "DekError",
          message: "voice engine sent /speakers elsewhere, with a 307",
          hint: expect.stringContaining("/elsewhere"),
        });
      },
    );
    expect(followed).toBe(false);
  });
});
