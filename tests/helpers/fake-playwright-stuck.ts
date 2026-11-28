#!/usr/bin/env bun
// Stands in for a Playwright worker whose drawing never ends: dek's own worker loop around a
// Chromium that only records being closed. It writes `<dir>/ready` once the browser is up and
// `<dir>/closed` when the browser is closed, where `dir` is the request's.
import type { Browser } from "playwright";
import { runPlaywrightWorker } from "../../src/core/playwright.ts";

let dir = "";
const browser = {
  close: async () => {
    await Bun.write(`${dir}/closed`, "");
  },
} as unknown as Browser;

await runPlaywrightWorker(
  async (_browser, request: { dir: string }) => {
    dir = request.dir;
    await Bun.write(`${dir}/ready`, "");
    await new Promise(() => {
      setInterval(() => {}, 1000);
    });
    return {};
  },
  { launch: async () => browser } as never,
);
