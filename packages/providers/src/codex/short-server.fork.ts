import { startAppServer } from "./process";

/**
 * How long a short-lived app-server may take for its job, start-up included. Each leaves the 5
 * seconds that closing may take before what waits for it gives up: the server gives a fork and a
 * list 60 seconds and hiding 120, and a message sent after a crash (30 seconds) waits until the
 * thread is archived.
 */
const LIMITS_MS = { fork: 45_000, list: 45_000, hide: 110_000, archive: 20_000 };

export type ShortJob = keyof typeof LIMITS_MS;

/**
 * `startAppServer` for one short job. At the job's limit the process is stopped, and the
 * handshake and every request fail at once, without waiting for the process to end.
 */
export async function startShortServer(
  job: ShortJob,
  ...[exe, handlers, opts]: Parameters<typeof startAppServer>
): ReturnType<typeof startAppServer> {
  const limit = new AbortController();
  const late = new Promise<never>((_, reject) => {
    setTimeout(() => {
      reject(new Error(`Codex did not answer within ${LIMITS_MS[job] / 1000} seconds`));
      limit.abort();
    }, LIMITS_MS[job]).unref();
  });
  // Nothing waits for it any more once the job is done.
  late.catch(() => {});
  const inTime = <T>(step: Promise<T>): Promise<T> => Promise.race([step, late]);
  const server = await inTime(startAppServer(exe, handlers, { ...opts, signal: limit.signal }));
  const request = server.rpc.request.bind(server.rpc);
  server.rpc.request = (method, params) => inTime(request(method, params));
  return server;
}
