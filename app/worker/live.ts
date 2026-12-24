import { DurableObject } from "cloudflare:workers";

/** Relay for live location sharing (ADR-082). One Durable Object per group passes on what its members
 * send. Positions and names are encrypted with a key that only the link holds, so none of it can be read
 * here. The map itself is static files; only `/live/*` (and addresses that don't exist) reach this code. */

export interface Env {
  GROUPS: DurableObjectNamespace<Group>;
  CONNECTS: RateLimit;
}

const MAX_HOURS = 24;
const MAX_MEMBERS = 20;
const MAX_CHARS = 800; // a sealed position is ~250
const MIN_GAP_MS = 800; // the app sends every 5 s
const MAX_TOO_FAST = 30;

/** Why the server ended a connection; the app's copy is in src/ui/livesocket.ts. */
const REPLACED = 4001; // the same member connected again
const FULL = 4003;
const ENDED = 4004;
const TOO_FAST = 4008;
const BYE = 4000;

/** Kept with each connection, also while the object sleeps. */
interface Conn {
  m: string; // member
  p?: string; // last sealed position
  at: number;
  fast: number;
  over?: boolean; // replaced or left: its closing says nothing about the member
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const group = /^\/live\/([0-9a-f]{32})$/.exec(url.pathname)?.[1];
    const member = url.searchParams.get("m") ?? "";
    const until = Number(url.searchParams.get("until"));
    if (!group || !/^[0-9a-f]{16}$/.test(member) || !Number.isSafeInteger(until)) return new Response("Not found", { status: 404 });
    if (req.headers.get("Upgrade") !== "websocket") return new Response("Expected a WebSocket", { status: 426 });
    // Keeps other websites from using the relay through their visitors' browsers.
    if (!/^(https:\/\/fishtopo\.com|http:\/\/localhost:\d+)$/.test(req.headers.get("Origin") ?? "")) return new Response("Forbidden", { status: 403 });
    const { success } = await env.CONNECTS.limit({ key: req.headers.get("CF-Connecting-IP") ?? "" });
    if (!success) return new Response("Too many connections", { status: 429 });
    return env.GROUPS.get(env.GROUPS.idFromName(group)).fetch(req);
  },
} satisfies ExportedHandler<Env>;

export class Group extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    // Answered without waking the object.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
  }

  override async fetch(req: Request): Promise<Response> {
    const q = new URL(req.url).searchParams;
    const m = q.get("m")!;
    const [client, server] = Object.values(new WebSocketPair()) as [WebSocket, WebSocket];
    const refuse = (code: number, why: string) => {
      server.accept();
      server.close(code, why);
      return new Response(null, { status: 101, webSocket: client });
    };
    // The end is part of what the group's name is made from, so all members bring the same one.
    const asked = Number(q.get("until"));
    const now = Date.now();
    if (asked <= now || asked > now + (MAX_HOURS * 60 + 5) * 60_000) return refuse(ENDED, "ended");
    if ((await this.ctx.storage.getAlarm()) === null) await this.ctx.storage.setAlarm(asked);

    const kept = await this.ctx.storage.list<string>(); // last positions of members who lost their connection
    const known = new Set([...kept.keys(), ...this.conns().map(([, c]) => c.m)]);
    if (!known.has(m) && known.size >= MAX_MEMBERS) return refuse(FULL, "full");

    let p = kept.get(m);
    for (const [ws, c] of this.conns()) {
      if (c.m !== m) continue;
      p = c.p ?? p;
      this.end(ws, c, REPLACED, "replaced");
    }
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({ m, p, at: 0, fast: 0 } satisfies Conn);
    if (kept.has(m)) await this.ctx.storage.delete(m);
    for (const [id, pos] of kept) if (id !== m) server.send(JSON.stringify({ m: id, p: pos }));
    for (const [, c] of this.conns()) if (c.m !== m && c.p) server.send(JSON.stringify({ m: c.m, p: c.p }));
    this.tellWhoIsOn();
    return new Response(null, { status: 101, webSocket: client });
  }

  override async webSocketMessage(ws: WebSocket, msg: string | ArrayBuffer) {
    const c = ws.deserializeAttachment() as Conn;
    if (c.over || typeof msg !== "string") return;
    if (msg === "bye") {
      this.end(ws, c, BYE, "bye");
      this.send({ m: c.m, gone: true });
      this.tellWhoIsOn();
      return;
    }
    if (msg.length > MAX_CHARS || !/^[\w-]+$/.test(msg)) return;
    const now = Date.now();
    if (now - c.at < MIN_GAP_MS) {
      ws.serializeAttachment({ ...c, fast: c.fast + 1 } satisfies Conn);
      if (c.fast >= MAX_TOO_FAST) ws.close(TOO_FAST, "too fast");
      return;
    }
    ws.serializeAttachment({ m: c.m, p: msg, at: now, fast: 0 } satisfies Conn);
    this.send({ m: c.m, p: msg }, ws);
  }

  override async webSocketClose(ws: WebSocket) {
    await this.lost(ws);
  }

  override async webSocketError(ws: WebSocket) {
    await this.lost(ws);
  }

  /** The group's time is up: nothing of it stays. */
  override async alarm() {
    for (const [ws, c] of this.conns()) this.end(ws, c, ENDED, "ended");
    await this.ctx.storage.deleteAll();
  }

  /** A connection dropped without a goodbye: the others keep seeing the last position, also those who join later. */
  private async lost(ws: WebSocket) {
    const c = ws.deserializeAttachment() as Conn;
    if (c.over) return;
    ws.serializeAttachment({ ...c, over: true } satisfies Conn);
    if (c.p) await this.ctx.storage.put(c.m, c.p);
    this.tellWhoIsOn();
  }

  private end(ws: WebSocket, c: Conn, code: number, why: string) {
    ws.serializeAttachment({ m: c.m, at: 0, fast: 0, over: true } satisfies Conn);
    try {
      ws.close(code, why);
    } catch {
      // already closed
    }
  }

  private conns(): [WebSocket, Conn][] {
    return this.ctx
      .getWebSockets()
      .map((ws): [WebSocket, Conn] => [ws, ws.deserializeAttachment() as Conn])
      .filter(([, c]) => c && !c.over);
  }

  /** Everyone connected, sharing or not, so that nobody can watch unseen. */
  private tellWhoIsOn() {
    this.send({ on: this.conns().map(([, c]) => c.m) });
  }

  private send(msg: object, except?: WebSocket) {
    const text = JSON.stringify(msg);
    for (const [ws] of this.conns()) {
      if (ws === except) continue;
      try {
        ws.send(text);
      } catch {
        // closing: webSocketClose follows
      }
    }
  }
}
