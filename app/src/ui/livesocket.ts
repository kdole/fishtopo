import { deriveKeys, type Keys, type LiveLink, type Position, seal, unseal } from "../lib/live";

/** The connection to the relay (worker/live.ts, ADR-082), opened again whenever it's lost. */

export interface LiveEvents {
  position(p: Position): void;
  /** They sent something that can't be read: they get everyone's position, and nobody sees theirs. */
  unreadable(member: string): void;
  gone(member: string): void;
  /** Everyone connected, whether or not they share. */
  on(members: string[]): void;
  connected(yes: boolean): void;
  over(why: "ended" | "full" | "replaced"): void;
}

const OVER: Record<number, "ended" | "full" | "replaced"> = { 4001: "replaced", 4003: "full", 4004: "ended" };
const BYE = 4000;
const PING_MS = 25_000;
const PONG_MS = 6000;
const OPEN_MS = 15_000;

export function openLive(link: LiveLink, token: string, events: LiveEvents) {
  let ws: WebSocket | null = null;
  let keys: Keys | null = null;
  let sealed: string | null = null; // the last position, sent first on every new connection
  let tries = 0;
  let over = false;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let silence: ReturnType<typeof setTimeout> | undefined; // no answer by then: the connection is dead
  let left: ((told: boolean) => void) | null = null;
  let queue: Promise<unknown> = Promise.resolve(); // messages in the order they came, though unsealing takes time

  const isOpen = () => ws?.readyState === WebSocket.OPEN;
  const drop = () => {
    clearTimeout(silence);
    const old = ws;
    ws = null;
    old?.close();
    if (old) events.connected(false);
  };
  const again = () => {
    if (over) return;
    clearTimeout(retry);
    retry = setTimeout(connect, Math.min(1000 * 2 ** tries++, 30_000) * (0.5 + Math.random() / 2));
  };
  const expectAnswer = (ms: number) => {
    clearTimeout(silence);
    silence = setTimeout(() => (drop(), again()), ms);
  };

  async function handle(text: string) {
    const msg = JSON.parse(text) as { m?: string; p?: string; gone?: boolean; on?: string[] };
    if (over) return;
    if (msg.on) events.on(msg.on);
    else if (msg.m && msg.gone) events.gone(msg.m);
    else if (msg.m && msg.p) {
      const p = await unseal(keys!.key, msg.p, msg.m);
      if (over) return;
      if (p) events.position(p);
      else events.unreadable(msg.m);
    }
  }

  async function connect() {
    clearTimeout(retry);
    keys ??= await deriveKeys(link);
    if (over || ws) return;
    const url = new URL(`/live/${keys.group}?token=${token}&until=${link.until}`, location.href);
    url.protocol = url.protocol.replace("http", "ws");
    const s = (ws = new WebSocket(url));
    expectAnswer(OPEN_MS);
    s.onopen = () => {
      if (s !== ws) return;
      clearTimeout(silence);
      tries = 0;
      if (sealed) s.send(sealed);
      events.connected(true);
    };
    s.onmessage = (ev: MessageEvent<string>) => {
      if (s !== ws) return;
      clearTimeout(silence);
      if (ev.data !== "pong") queue = queue.then(() => handle(ev.data)).catch((e: unknown) => console.error(e));
    };
    s.onclose = (ev) => {
      if (s !== ws) return; // an older connection, which can take long to close
      if (left) return left(ev.code === BYE);
      drop();
      const why = OVER[ev.code];
      if (!why) return again();
      end();
      events.over(why);
    };
  }

  /** Ask whether the connection still lives; or try now, not at the next turn. */
  const wake = () => {
    if (over) return;
    if (isOpen()) {
      ws!.send("ping");
      expectAnswer(PONG_MS);
    } else if (!ws) {
      tries = 0;
      void connect();
    }
  };
  const onVisible = () => document.visibilityState === "visible" && wake();
  const pings = setInterval(() => isOpen() && wake(), PING_MS);
  addEventListener("online", wake);
  document.addEventListener("visibilitychange", onVisible);

  function end() {
    over = true;
    clearTimeout(retry);
    clearTimeout(silence);
    clearInterval(pings);
    removeEventListener("online", wake);
    document.removeEventListener("visibilitychange", onVisible);
  }
  void connect();

  return {
    async send(p: Position) {
      keys ??= await deriveKeys(link);
      const text = await seal(keys.key, p);
      if (over) return;
      sealed = text;
      if (isOpen()) ws!.send(text);
    },
    /** Leave the group. False if the server couldn't be told: the others keep the last position. */
    async leave(): Promise<boolean> {
      const s = ws;
      const reachable = isOpen();
      end();
      const told =
        reachable &&
        (await new Promise<boolean>((done) => {
          left = done; // the server closes with BYE once it has forgotten the position
          setTimeout(() => done(false), 4000);
          s!.send("bye");
        }));
      ws = null;
      s?.close();
      return told;
    },
  };
}
