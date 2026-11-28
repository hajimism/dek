# 116. Stop what dek started when dek is stopped, put a dist file in place whole, and change a file the decks share one writer at a time

Date: 2026-11-28

## Status

Accepted

Amends [110. Run one dev server for each deck, each holding a lock of its own](0110-run-one-dev-server-for-each-deck-each-holding-a-lock-of-its-own.md)

Amends [104. Build a PPTX again from JSON an agent writes, with dekc pptx spec and dekc pptx --from](0104-build-a-pptx-again-from-json-an-agent-writes-with-dekc-pptx-spec-and-dekc-pptx-from.md)

## Context

Issue 175 looked at what dek leaves behind when it, or something it started, does not get to its end.

- **A command dek started outlives a dek that is stopped.** `runPiped` stops a command at its timeout, SIGTERM and then SIGKILL two seconds later, but a `dekc` that is itself told to stop passed nothing on. Outside the dev server no signal was handled, so a `dekc lint --visual` killed by an agent's own timeout left its Playwright worker running, with Chromium, for up to ten minutes. Playwright closes its browsers on SIGTERM but does not exit, so a worker stopped at its timeout waited for the SIGKILL, which could land while Chromium was still closing. The dev server's slide-script evaluation started its worker outside `runPiped`, with a SIGTERM and nothing after it.
- **A file in `dist/` could be left half written.** `dekc pdf` had Chromium write `dist/<deck>.pdf` itself, and `dekc video` had ffmpeg write `dist/<deck>.mp4`: either stopped halfway left a file cut short where a whole one had been, which goes against [criterion 7](../docs/guide/agent-criteria.md), a command that fails changes nothing. `dekc pptx` and `dekc pptx --from` already wrote theirs whole.
- **`dekc pptx --from` read its inputs loosely.** A relative `--from` was read from dek's own working directory, not the one the command was given; `spec.json` was read past `safe-fs.ts`, and one that was not JSON threw a `SyntaxError`.
- **The dev server's watch of `decks/` could end the server.** Its watcher had no listener for `error`, which Node then throws; the poll that backs it up was started only if the watch was, so a folder that could not be watched got neither; and every write under `decks/` read the whole project again at once.
- **Two servers could lose each other's marks and notes.** Since [ADR 110](0110-run-one-dev-server-for-each-deck-each-holding-a-lock-of-its-own.md) each deck may have its own dev server, and `.dek/marks.json` and `.dek/annotations.json` hold every deck's entries. Each was read, changed and written with nothing between the writers. ADR 110 accepted the loss of a mark or a note made within a few milliseconds of another deck's.
- **`dekc voice say --json` played the audio,** and held the command for as long as the player took, up to five minutes, with no one listening. The voice engine's answers were cast to their types unread, and a redirect was followed with the sentence to speak in the request.

## Decision

**A signal that ends dek ends what dek started.** While a command runs under `runPiped`, SIGINT, SIGTERM and SIGHUP are passed on to it, and dek then exits as the signal would have made it: 130, 143 or 129. Where something else listens for the signal, as the dev server does to close first, the exit is that listener's.

**A Playwright worker closes Chromium before it goes,** on any of the three signals, with the same exit codes, and when dek itself has gone, which a worker sees as its parent changing, as the dev server already did (`onOrphaned`, now in `src/core/spawn.ts`). A close that hangs does not keep it: it exits two seconds later regardless.

**The dev server's slide scripts are evaluated through `runPiped`,** which gains two things for it: `env`, the command's whole environment, since the scripts get an empty one ([ADR 28](0028-let-a-project-s-code-run-only-as-a-page-a-ref-s-only-in-an-offline-sandbox-and-the-dev-server-act-only-for-its-own-pages.md)), and the output a command had written when it was stopped, on the `OverrunError`, since a script the evaluator finished still counts. `dekc lint`'s own evaluation is synchronous and stays on `spawnSync`.

**`dist/<deck>.pdf` and `dist/<deck>.mp4` are put in place whole.** The worker takes the PDF from Chromium as bytes and writes it with `replaceFile`. ffmpeg writes a new name beside the video, with its extension, which is renamed over the video once ffmpeg has exited 0 (`writtenBeside` in `safe-fs.ts`). That name, and ffmpeg's folder of frames in the system's temp folder, are removed when dek exits before it is done with them, which a signal that ends dek now makes it do.

**`dekc pptx --from` reads a relative file from the folder the command ran in, and a `spec.json` that is not what `dekc pptx spec` writes skips the check,** as a missing or an older one does, with `dekc pptx <deck> spec` in the hint. The file is in a cache: one that is wrong is written again, and never fails a run. `dist/<deck>.pptx` is still written before it is checked, as [ADR 104](0104-build-a-pptx-again-from-json-an-agent-writes-with-dekc-pptx-spec-and-dekc-pptx-from.md) decided: an agent reads the diagnostics and the shots of the file it just wrote, and the next run starts from it.

**The watch of `decks/` only ever adds to the poll.** A watcher that cannot start, or fails later, is closed and the poll goes on, turned on at two seconds if it was off. An edit is acted on 50 ms after the last of its burst, and only an edit to a deck's folder or its `script.md`: one deeper in a deck changes no deck's being there.

**A file the decks share is changed by one writer at a time.** `.dek/marks.json`, `.dek/annotations.json` and `.dek/renames.json` are read and written while the writer holds `<file>.writing`, made where none is, which settles any race for it (`whileHolding` in `safe-fs.ts`). The guard holds the writer's process ID: one whose process no longer runs is taken over, and one still held after five seconds is an error that names the file. Reading takes no guard; `dekc annotations` takes it only when a note has moved and is written back.

**`dekc voice say --json` writes `.cache/voice/say.wav` and plays nothing,** as `dekc pub open --json` opens nothing ([ADR 47](0047-put-a-talk-on-dek-pub-with-the-dekc-pub-commands.md)): the result names the file. The engine's `/speakers` and `/audio_query` answers are read through schemas that keep every field the engine sent, since the query goes back to it whole, and an answer that is not that shape says which field. A redirect is not followed: it is an error that names where the engine pointed.

**What was not chosen:**

- **Starting each command in a process group of its own, and signalling the group.** It would reach what a command starts in turn, such as the rumdl binary behind its Node wrapper. A command in its own group no longer gets the terminal's Ctrl-C, which is why `spawn.ts` left it out, and passing the signal on covers the worker and its Chromium, which were the ones left behind.
- **Turning Playwright's own signal handlers off.** They close the browser too; closing it twice does no harm, and dek's adds only the exit.
- **Writing `dist/<deck>.pptx` after the check,** as the issue proposed for criterion 7. ADR 104 decided the other way on purpose, and the file is written whole either way.
- **A file for each deck's marks, notes and renames.** It would end the sharing, and change three names under `.dek/`, one of them committed ([ADR 49](0049-have-dekc-mv-record-each-rename-in-a-committed-dek-renames-json.md)), the `.gitignore` `dekc init` writes, and [ADR 7](0007-keep-annotations-in-dek-and-let-agents-list-them-with-dekc-annotations.md)'s "one file for the project". The guard keeps the names and closes the same gap.
- **Skipping the player with a flag of its own.** `--json` already says no one is at the terminal, and `DEK_VOICE_PLAY=0` remains for a person who wants it quiet.

## Consequences

- A `dekc` that an agent or a CI job kills leaves no Chromium and no ffmpeg behind, and no temp folder. A `dekc` killed with SIGKILL can pass nothing on; its Playwright worker notices within a second and closes Chromium, and an ffmpeg it left runs to its own end.
- dek's exit code after a signal is the shell's for that signal, where it was whatever the runtime gave.
- Evaluating slide scripts in the dev server can take up to three seconds longer when a script hangs: the two seconds before the SIGKILL and the second the output is waited for.
- `.dek/marks.json.writing` and its like exist for the few milliseconds of a write. A `git status` in that instant shows one; `dekc init`'s `.gitignore` does not name them.
- An engine whose audio query lacks a number dek reads is refused with the field's name, where it gave a talk of `NaN` lengths before.
- `tests/core/spawn.test.ts` holds the signals, for dek and for a worker; `tests/core/safe-fs.test.ts` holds the guard under six processes writing at once, a guard left by a dead process, and a file written beside another; `tests/core/video.test.ts`, `tests/core/pptx-from.test.ts`, `tests/server/project-watch.test.ts`, `tests/voice/engine.test.ts` and `tests/cli/voice.test.ts` hold the rest.
