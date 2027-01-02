// Fork (#6): the page's side, the real socket class and startRealtime over a WebSocket of the test's own.
import type { Snapshot } from "@codeden/contracts";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RealtimeSocket } from "@/lib/api/realtime-socket";
import { startRealtime } from "@/lib/realtime";
import { useConnectionStore } from "@/stores/connection";

const HELLO = { type: "hello", protocolVersion: 1, serverVersion: "1", seq: 5 };

class FakeSocket {
  static readonly OPEN = 1;
  static all: FakeSocket[] = [];
  readyState = 0;
  onopen?: () => void;
  onclose?: () => void;
  onmessage?: (event: { data: string }) => void;
  sent: string[] = [];
  constructor(readonly url: string) {
    FakeSocket.all.push(this);
  }
  send(data: string) {
    this.sent.push(data);
  }
  close() {
    this.readyState = 3;
    this.onclose?.();
  }
  say(message: unknown) {
    this.onmessage?.({ data: JSON.stringify(message) });
  }
  open() {
    this.readyState = 1;
    this.onopen?.();
    this.say(HELLO);
  }
}

const turn = () => vi.advanceTimersByTimeAsync(5);
const last = () => FakeSocket.all.at(-1) as FakeSocket;

/** A page with one fork query on screen; its snapshot arrives when `snapshot` is called. */
function page() {
  const socket = new RealtimeSocket("ws://test/ws");
  const { promise, resolve } = Promise.withResolvers<Snapshot>();
  const snapshot = async (seq = 5) => {
    resolve({ seq, runner: null, runners: [] } as unknown as Snapshot);
    await turn();
  };
  const queryClient = new QueryClient();
  const asked = { one: 0, two: 0, upstream: 0 };
  const show = (key: string[], name: keyof typeof asked) =>
    new QueryObserver(queryClient, {
      queryKey: key,
      staleTime: Number.POSITIVE_INFINITY,
      queryFn: async () => {
        asked[name] += 1;
        return asked[name];
      },
    }).subscribe(() => {});
  show(["fork", "one"], "one");
  show(["fork", "two", "project"], "two");
  show(["inbox"], "upstream");
  const client = {
    subscribe: socket.subscribe.bind(socket),
    onConnectionChange: socket.onState.bind(socket),
    getSnapshot: () => promise,
  };
  const stop = startRealtime(client as never, queryClient);
  return { socket, asked, snapshot, stop, queryClient };
}

beforeEach(() => {
  FakeSocket.all = [];
  vi.useFakeTimers();
  vi.stubGlobal("WebSocket", FakeSocket);
  useConnectionStore.setState({ socket: "connecting" });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("the fork's message on the page", () => {
  it("asks all fork routes at the first hello and after a lost connection", async () => {
    const { asked, snapshot, stop } = page();
    await snapshot();
    expect(asked).toEqual({ one: 1, two: 1, upstream: 1 });
    last().open();
    await turn();
    expect(asked).toEqual({ one: 2, two: 2, upstream: 1 });
    last().close();
    await vi.advanceTimersToNextTimerAsync();
    expect(FakeSocket.all).toHaveLength(2);
    last().open();
    await turn();
    expect(asked).toEqual({ one: 3, two: 3, upstream: 1 });
    stop();
  });

  it("asks one feature's routes for its message, and ignores names it doesn't know", async () => {
    const { asked, snapshot, stop } = page();
    await snapshot();
    last().open();
    await turn();
    last().say({ type: "fork", feature: "two", later: "a newer server's field" });
    last().say({ type: "fork", feature: "unknown" });
    last().say({ type: "some-newer-type" });
    await turn();
    expect(asked).toEqual({ one: 2, two: 3, upstream: 1 });
    stop();
  });

  it("asks when a transcript opened the socket first, so the hello reached nobody", async () => {
    const { socket, asked, snapshot, stop } = page();
    await turn();
    socket.watch("session", 1, () => {});
    last().open();
    last().say({ type: "fork", feature: "one" });
    await turn();
    // Nobody is subscribed yet: both messages are lost.
    expect(asked).toEqual({ one: 1, two: 1, upstream: 1 });
    await snapshot();
    expect(FakeSocket.all).toHaveLength(1);
    expect(asked).toEqual({ one: 2, two: 2, upstream: 1 });
    stop();
  });

  it.each(["hello", "message"])(
    "asks again when a first answer is older than the %s",
    async (kind) => {
      const { snapshot, stop, queryClient } = page();
      await snapshot();
      last().open();
      await turn();
      const queryKey = ["fork", "slow"];
      const answers: ((answer: string) => void)[] = [];
      new QueryObserver(queryClient, {
        queryKey,
        queryFn: () => new Promise<string>((resolve) => answers.push(resolve)),
      }).subscribe(() => {});
      expect(answers).toHaveLength(1);
      last().say(kind === "hello" ? HELLO : { type: "fork", feature: "slow" });
      await turn();
      answers[0]?.("free");
      await turn();
      expect(queryClient.getQueryData(queryKey)).toBeUndefined();
      answers[1]?.("held");
      await turn();
      expect(queryClient.getQueryData(queryKey)).toBe("held");
      stop();
    },
  );

  it("asks everything after a resync", async () => {
    const { asked, snapshot, stop } = page();
    await snapshot();
    last().open();
    await turn();
    last().say({ type: "resync", reason: "too_far_behind", seq: 9 });
    await turn();
    expect(asked.one).toBeGreaterThan(2);
    expect(asked.upstream).toBe(2);
    stop();
  });
});
