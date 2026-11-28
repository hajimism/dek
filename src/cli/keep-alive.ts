import { onOrphaned } from "../core/spawn.ts";
import type { DevServer } from "../server/dev.ts";
import { writeDevEvent } from "./format.ts";

/** How long a stop waits for the server to close before the process exits anyway. */
const SHUTDOWN_GRACE_MS = 2_000;

/**
 * Serve until told to stop: Ctrl-C, a kill, a closed terminal, or the process that started the
 * server going away, so a test run or an editor that dies without cleaning up leaves no server
 * holding a port.
 */
export async function keepDevServer(server: DevServer): Promise<void> {
  const stop = stopOnce(
    () => server.close(),
    (code) => process.exit(code),
  );
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
    process.on(signal, stop);
  }
  onOrphaned(stop);
  // A server scoped to one deck has nothing to tell apart; one that serves several names each.
  server.events.listen((event) =>
    writeDevEvent(event, process.stderr, {
      cwd: process.cwd(),
      ...(server.deckDir === undefined ? { deck: event.deck } : {}),
    }),
  );
  await new Promise<void>(() => {
    /* keep the process alive until stopped */
  });
}

/** A stop that closes once however often it is asked, and exits even if the close never ends. */
export function stopOnce(
  close: () => Promise<void>,
  exit: (code: number) => void,
  graceMs = SHUTDOWN_GRACE_MS,
): () => void {
  let stopping = false;
  return () => {
    if (stopping) {
      return;
    }
    stopping = true;
    setTimeout(() => exit(0), graceMs).unref();
    void close().finally(() => exit(0));
  };
}
