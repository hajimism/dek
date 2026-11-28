#!/usr/bin/env bun
// An ffmpeg that fails halfway: it writes the start of a video where it was told to, then exits 1.
const out = Bun.argv.at(-1);
if (out?.endsWith(".mp4")) {
  await Bun.write(out, "half a vid");
}
console.error("intentional ffmpeg failure");
process.exit(1);
