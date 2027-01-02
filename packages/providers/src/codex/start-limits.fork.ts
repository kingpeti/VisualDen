import { ProviderSessionError } from "../adapter";
import { startAppServer } from "./process";
import { openCodexThread } from "./thread-open";

/**
 * How long Codex may take to answer the handshake. The server gives up on a session's start after
 * 60 seconds and on a message, which starts Codex again after a crash, after 30.
 */
const FIRST_MS = 45_000;
const AGAIN_MS = 25_000;
/**
 * How long it may take to open the conversation. Codex waits there for MCP servers marked as
 * `required`, up to their own `startup_timeout_sec`, so this only ends a Codex that hangs.
 */
const OPEN_MS = 5 * 60_000;

/** Stops a session's app-server that is silent at its start, or whose session is closed then. */
export class StartLimits {
  private limitMs = FIRST_MS;
  private handshake: AbortController | undefined;

  /** `startAppServer` within the limit. */
  async start(
    ...[exe, handlers, opts]: Parameters<typeof startAppServer>
  ): ReturnType<typeof startAppServer> {
    const stop = new AbortController();
    this.handshake = stop;
    const onExit: typeof handlers.onExit = (...exit) => {
      // One that was given up may end when the next one already runs a turn.
      if (!stop.signal.aborted) handlers.onExit(...exit);
    };
    const starting = startAppServer(exe, { ...handlers, onExit }, { ...opts, signal: stop.signal });
    try {
      const late = `Codex did not answer within ${this.limitMs / 1000} seconds`;
      const server = await within(this.limitMs, late, stop, starting);
      this.limitMs = AGAIN_MS;
      return server;
    } finally {
      this.handshake = undefined;
    }
  }

  /** `openCodexThread` within the limit: at a start, and before each message that reopens it. */
  async openThread(
    ...[rpc, resumeId, settings, onResumeFailed]: Parameters<typeof openCodexThread>
  ): ReturnType<typeof openCodexThread> {
    const stop = new AbortController();
    const opening = openCodexThread(rpc, resumeId, settings, (message) => {
      // The resume didn't fail, it was given up: the next start resumes the same thread.
      if (!stop.signal.aborted) onResumeFailed(message);
    });
    const late = `Codex did not open the conversation within ${OPEN_MS / 60_000} minutes`;
    try {
      return await within(OPEN_MS, late, stop, opening);
    } catch (error) {
      // Only one process at a time may have the conversation open, so the next one waits for this.
      if (stop.signal.aborted) await rpc.close();
      throw error;
    }
  }

  /** The session is closed: stops an app-server that it doesn't know yet. */
  close(): void {
    this.handshake?.abort(new ProviderSessionError("closed", "Session is closed"));
  }
}

/** Waits for `step`. Fails at the limit, which aborts `stop`, or as soon as `stop` is aborted. */
async function within<T>(
  limitMs: number,
  late: string,
  stop: AbortController,
  step: Promise<T>,
): Promise<T> {
  const stopped = new Promise<never>((_, reject) => {
    stop.signal.addEventListener("abort", () => reject(stop.signal.reason));
  });
  const timer = setTimeout(() => stop.abort(new Error(late)), limitMs);
  try {
    return await Promise.race([step, stopped]);
  } finally {
    clearTimeout(timer);
  }
}
