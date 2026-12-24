import { DurableObject } from "cloudflare:workers";
import { addressKey, type Allowance, fullAllowance, memberId, spend } from "./limits";

/** Relay for live location sharing (ADR-082). One Durable Object per group passes on what its members
 * send. Positions and names are encrypted with a key that only the link holds, so none of it can be read
 * here. The map itself is static files; only `/live/*` (and addresses that don't exist) reach this code. */

export interface Env {
  GROUPS: DurableObjectNamespace<Group>;
  CONNECTS: RateLimit;
}

const MAX_HOURS = 24;
const MAX_MEMBERS = 20;
const LEFT = "left"; // storage key, beside the members' own: who said goodbye, the latest last
const MAX_LEFT = 100;
const MAX_CHARS = 800; // a sealed position is ~250

/** Why the server ended a connection; the app's copy is in src/ui/livesocket.ts. */
const REPLACED = 4001; // the same member connected again
const FULL = 4003;
const ENDED = 4004;
const MALFORMED = 4007;
const TOO_FAST = 4008;
const BYE = 4000;

/** Kept with each connection, also while the object sleeps. */
interface Conn {
  m: string; // member
  p?: string; // last sealed position
  may: Allowance; // messages
  over?: boolean; // replaced or left: its closing says nothing about the member
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const group = /^\/live\/([0-9a-f]{32})$/.exec(url.pathname)?.[1];
    const token = url.searchParams.get("token") ?? "";
    const until = Number(url.searchParams.get("until"));
    if (!group || !/^[0-9a-f]{32}$/.test(token) || !Number.isSafeInteger(until)) return new Response("Not found", { status: 404 });
    if (req.headers.get("Upgrade") !== "websocket") return new Response("Expected a WebSocket", { status: 426 });
    // Keeps other websites from using the relay through their visitors' browsers.
    if (!/^(https:\/\/fishtopo\.com|http:\/\/localhost:\d+)$/.test(req.headers.get("Origin") ?? "")) return new Response("Forbidden", { status: 403 });
    const { success } = await env.CONNECTS.limit({ key: addressKey(req.headers.get("CF-Connecting-IP") ?? "") });
    if (!success) return new Response("Too many connections", { status: 429 });
    // The group knows members by the name made from their token, never by one they claim.
    url.search = `?m=${await memberId(token)}&until=${until}`;
    return env.GROUPS.get(env.GROUPS.idFromName(group)).fetch(new Request(url, req));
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

    const kept = await this.kept();
    const known = new Set([...kept.keys(), ...this.conns().map(([, c]) => c.m)]);
    if (!known.has(m) && known.size >= MAX_MEMBERS) return refuse(FULL, "full");

    let p = kept.get(m);
    for (const [ws, c] of this.conns()) {
      if (c.m !== m) continue;
      p = c.p ?? p;
      this.end(ws, c, REPLACED, "replaced");
    }
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({ m, p, may: fullAllowance(now) } satisfies Conn);
    if (kept.has(m)) await this.ctx.storage.delete(m);
    if (p) await this.sendAll(server, m); // else once they have shared a position
    this.tellWhoIsOn();
    return new Response(null, { status: 101, webSocket: client });
  }

  override async webSocketMessage(ws: WebSocket, msg: string | ArrayBuffer) {
    const c = ws.deserializeAttachment() as Conn;
    if (c.over) return;
    if (typeof msg !== "string") return this.expel(ws, MALFORMED, "malformed");
    if (msg === "bye") {
      this.end(ws, c, BYE, "bye");
      this.send({ m: c.m, gone: true });
      this.tellWhoIsOn();
      const left = (await this.left()).filter((id) => id !== c.m);
      await this.ctx.storage.put(LEFT, [...left, c.m].slice(-MAX_LEFT).join(","));
      return;
    }
    if (msg.length > MAX_CHARS || !/^[\w-]+$/.test(msg)) return this.expel(ws, MALFORMED, "malformed");
    const may = spend(c.may, Date.now());
    if (!may) return this.expel(ws, TOO_FAST, "too fast");
    ws.serializeAttachment({ m: c.m, p: msg, may } satisfies Conn);
    // Only to those who share too.
    for (const [other, o] of this.conns()) if (other !== ws && o.p) this.sendTo(other, { m: c.m, p: msg });
    if (!c.p) await this.sendAll(ws, c.m);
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

  /** Everyone else's last position, for a member who has shared their own; and who has left, which they
   * missed if they had no connection then. */
  private async sendAll(ws: WebSocket, m: string) {
    const last = await this.kept();
    for (const [, c] of this.conns()) if (c.p) last.set(c.m, c.p);
    last.delete(m);
    for (const id of await this.left()) if (id !== m && !last.has(id)) this.sendTo(ws, { m: id, gone: true });
    for (const [id, p] of last) this.sendTo(ws, { m: id, p });
  }

  /** Last positions of members who lost their connection. */
  private async kept(): Promise<Map<string, string>> {
    const all = await this.ctx.storage.list<string>();
    all.delete(LEFT);
    return all;
  }

  private async left(): Promise<string[]> {
    return (await this.ctx.storage.get<string>(LEFT))?.split(",") ?? [];
  }

  /** Our app never does what this is for. What they send until the connection is closed is ignored. */
  private async expel(ws: WebSocket, code: number, why: string) {
    await this.lost(ws);
    try {
      ws.close(code, why);
    } catch {
      // already closed
    }
  }

  private end(ws: WebSocket, c: Conn, code: number, why: string) {
    ws.serializeAttachment({ m: c.m, may: c.may, over: true } satisfies Conn);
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

  /** Everyone connected, sharing or not. */
  private tellWhoIsOn() {
    this.send({ on: this.conns().map(([, c]) => c.m) });
  }

  private send(msg: object) {
    for (const [ws] of this.conns()) this.sendTo(ws, msg);
  }

  private sendTo(ws: WebSocket, msg: object) {
    try {
      ws.send(JSON.stringify(msg));
    } catch {
      // closing: webSocketClose follows
    }
  }
}
