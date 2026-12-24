import { LngLat, LngLatBounds, type Map as MlMap, Marker } from "maplibre-gl";
import { formatLatLon } from "../lib/coords";
import { formatCourse, formatDistance, leg } from "../lib/geo";
import {
  cleanName, type Fix, formatAge, formatSpeed, FRESH_MS, initials, linkUrl, type LiveLink, MAX_NAME, type Member as Identity, memberColor, newLink, newMember,
  parseLink, type Position, roughness, speedAndCourse, steadyCourse,
} from "../lib/live";
import { button, h } from "./dom";
import { type LiveEvents, openLive } from "./livesocket";
import { linkRow } from "./share";
import { closeSheet, openSheet } from "./sheet";

/** Live location sharing (ADR-082): start or join a group, the members on the map, the list of them. Your
 * position is sent only while you're in a group, and joining one always takes a tap. */

const SESSION_KEY = "fishtopo.live"; // the group, to rejoin it
const HERE_KEY = "fishtopo.live.on"; // in sessionStorage: this tab was sharing, so a reload goes on
const LEAVING_KEY = "fishtopo.live.leaving"; // groups that still have to forget our last position
const NAME_KEY = "fishtopo.live.name";
const HOURS = [2, 8, 24];
const SEND_MS = 5000;
const SEND_STILL_MS = 30_000; // when not moving
const STILL_M = 10;
const STILL_SPEED = 0.257; // 0.5 kn
const FIRST_FIX_MS = 30_000;
const LEAVE_AGAIN_MS = 10_000;

interface Session extends LiveLink, Identity {
  name: string;
}

const load = (store: "localStorage" | "sessionStorage", key: string) => {
  try {
    return window[store].getItem(key);
  } catch {
    return null; // storage blocked
  }
};
const save = (store: "localStorage" | "sessionStorage", key: string, value: string | null) => {
  try {
    if (value === null) window[store].removeItem(key);
    else window[store].setItem(key, value);
  } catch {
    // storage blocked: sharing works, but not past a reload
  }
};

const usable = (s: Session | null) =>
  !!s && !!parseLink(new URL(linkUrl(location.origin, s)).hash) && /^[0-9a-f]{16}$/.test(s.id) && /^[0-9a-f]{32}$/.test(s.token) && !!cleanName(s.name) && s.until > Date.now();

function savedSession(): Session | null {
  try {
    const s = JSON.parse(load("localStorage", SESSION_KEY) ?? "null") as Session | null;
    return usable(s) ? s : null;
  } catch {
    return null;
  }
}

function leavingGroups(): Session[] {
  try {
    return (JSON.parse(load("localStorage", LEAVING_KEY) ?? "[]") as Session[]).filter(usable);
  } catch {
    return [];
  }
}
function setLeaving(s: Session, yes: boolean) {
  const all = [...leavingGroups().filter((x) => x.token !== s.token), ...(yes ? [s] : [])];
  save("localStorage", LEAVING_KEY, all.length ? JSON.stringify(all) : null);
}

/** Connect only to take our last position back, trying until it's done; after a reload too (`wireLive`).
 * Resolves once the group has forgotten it. */
function takeBack(s: Session): Promise<void> {
  setLeaving(s, true);
  return new Promise((done) => {
    const finished = () => (setLeaving(s, false), done());
    const attempt = () => {
      if (s.until <= Date.now()) return finished();
      const quiet = () => {};
      const socket = openLive(s, s.token, {
        position: quiet, unreadable: quiet, gone: quiet, on: quiet,
        over: (why) => why !== "replaced" && finished(), // replaced: another tab is at it
        connected: (yes) => {
          if (yes) void socket.leave().then((told) => (told ? finished() : setTimeout(attempt, LEAVE_AGAIN_MS)));
        },
      });
    };
    attempt();
  });
}

function formatEnd(ms: number): string {
  const d = new Date(ms);
  const time = d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  return d.toDateString() === new Date().toDateString() ? time : `${d.toLocaleDateString([], { weekday: "long" })} ${time}`;
}

/** Follows the GPS; calls back with speed and course, the device's own or worked out from earlier fixes. */
function followGps(onFix: (f: Fix & { speed: number | null; course: number | null }) => void, onError: (e: GeolocationPositionError) => void) {
  const options = { enableHighAccuracy: true, maximumAge: 0 };
  let recent: Fix[] = [];
  let last = Date.now();
  let stopped = false; // an answer asked for by `ask` can still come after that
  const got = ({ coords: c }: GeolocationPosition) => {
    if (stopped) return;
    const f: Fix = { lat: c.latitude, lon: c.longitude, t: Date.now(), accuracy: c.accuracy };
    last = f.t;
    recent = recent.filter((r) => f.t - r.t < 30_000);
    onFix({ ...f, ...speedAndCourse(c, recent, f) });
    recent.push(f);
  };
  const failed = (e: GeolocationPositionError) => void (stopped || onError(e));
  let watch = navigator.geolocation.watchPosition(got, failed, options);
  // Some browsers report only changes: ask, so that someone at anchor doesn't look lost.
  const ask = setInterval(() => {
    if (Date.now() - last >= SEND_STILL_MS - SEND_MS) navigator.geolocation.getCurrentPosition(got, failed, { ...options, timeout: 20_000 });
  }, SEND_MS);
  // iOS can leave a watch dead after the phone was locked.
  const onVisible = () => {
    if (document.visibilityState !== "visible") return;
    navigator.geolocation.clearWatch(watch);
    watch = navigator.geolocation.watchPosition(got, failed, options);
  };
  document.addEventListener("visibilitychange", onVisible);
  return () => {
    stopped = true;
    navigator.geolocation.clearWatch(watch);
    clearInterval(ask);
    document.removeEventListener("visibilitychange", onVisible);
  };
}

/** Keeps the screen on, since a locked phone stops sending. Browsers let go when the page is hidden. */
function keepScreenOn() {
  let lock: WakeLockSentinel | undefined;
  let stopped = false;
  const ask = async () => {
    if (document.visibilityState !== "visible" || !("wakeLock" in navigator)) return;
    try {
      const l = await navigator.wakeLock.request("screen");
      if (stopped) void l.release();
      else lock = l;
    } catch {
      // low battery, or not allowed: the hint in the list says to keep the screen on
    }
  };
  void ask();
  document.addEventListener("visibilitychange", ask);
  return () => {
    stopped = true;
    document.removeEventListener("visibilitychange", ask);
    void lock?.release();
  };
}

type Member = Position & { at: number }; // at: when it was so by our clock, never in the future

/** The triangle for the course, tucked behind the face; its border is as wide as the face's (2.5 px). */
const ARROW = '<svg viewBox="-24 -24 48 48" aria-hidden="true"><path d="M0-31.5L12-8H-12Z"/></svg>';

/** A member on the map: initials on their colour, a triangle for the course, speed or age below. */
function memberIcon(id: string, mine: boolean, onclick: () => void) {
  const arrow = h("i", { className: "arrow", innerHTML: ARROW });
  const face = h("span", { className: "face" });
  const label = h("span", { className: "label" });
  const el = h("button", { type: "button", className: `member${mine ? " mine" : ""}` }, h("span", { className: "body" }, arrow, face, label));
  el.style.setProperty("--color", memberColor(id));
  el.addEventListener("click", (ev) => {
    ev.stopPropagation(); // not also a tap on the map
    onclick();
  });
  return {
    el,
    update(p: Member) {
      const age = Date.now() - p.at;
      const fresh = age < FRESH_MS;
      const course = fresh ? steadyCourse(p) : null;
      face.textContent = initials(p.name);
      arrow.hidden = course === null;
      arrow.style.transform = `rotate(${course ?? 0}deg)`;
      label.textContent = [!fresh ? formatAge(age) : p.speed === null ? "" : formatSpeed(p.speed), roughness(p)].filter(Boolean).join(" · ");
      el.dataset.age = fresh ? "fresh" : age < 5 * FRESH_MS ? "old" : "stale";
      el.ariaLabel = [p.name, label.textContent].filter(Boolean).join(", ");
    },
  };
}

/** Runs one group from joining to leaving. */
function runSession(map: MlMap, s: Session, first: Position | null, onOver: (why: "ended" | "full" | "replaced") => void) {
  const members = new Map<string, Member>();
  const icons = new Map<string, { marker: Marker; icon: ReturnType<typeof memberIcon> }>();
  let on: string[] = [];
  const unreadable = new Set<string>();
  let connected = false;
  let gpsLost = false;
  let sent: Position | null = null;
  let latest: Position | null = null;

  const pill = button("", openList);
  pill.id = "live-pill";
  document.body.append(pill);
  const status = h("div", { className: "hint", role: "status" });
  const list = h("ul", { className: "mark-list" });
  const rows = new Map<string, { li: HTMLLIElement; dot: HTMLElement; name: HTMLElement; info: HTMLElement }>();
  let detail: { id: string; body: HTMLElement } | null = null;

  const info = (p: Member) => {
    const age = Date.now() - p.at;
    const course = steadyCourse(p);
    const me = members.get(s.id);
    const away = me && p.id !== s.id ? [`${formatDistance(leg([me.lon, me.lat], [p.lon, p.lat]).m)} away`] : [];
    return [...(age < FRESH_MS ? [...(p.speed !== null ? [formatSpeed(p.speed)] : []), ...(course !== null ? [formatCourse(course)] : [])] : [formatAge(age)]), ...away, roughness(p)].filter(Boolean).join(" · ");
  };
  const displayName = (p: Member) => (p.id === s.id ? `${p.name} (you)` : p.name);

  function render() {
    const all = [...members.values()].sort((a, b) => Number(b.id === s.id) - Number(a.id === s.id) || a.name.localeCompare(b.name));
    for (const p of all) {
      let i = icons.get(p.id);
      if (!i) {
        const icon = memberIcon(p.id, p.id === s.id, () => openMember(p.id));
        icons.set(p.id, (i = { icon, marker: new Marker({ element: icon.el }).setLngLat([p.lon, p.lat]).addTo(map) }));
      }
      i.icon.update(p);
      i.marker.setLngLat([p.lon, p.lat]);
      // Rows are kept and changed in place: one replaced under a finger would lose the tap.
      let r = rows.get(p.id);
      if (!r) {
        const dot = h("span", { className: "member-dot" });
        const [name, about] = [h("b"), h("small")];
        const b = button("", () => openMember(p.id));
        b.append(dot, h("span", {}, name, about));
        dot.style.background = memberColor(p.id);
        rows.set(p.id, (r = { li: h("li", {}, b), dot, name, info: about }));
      }
      r.dot.textContent = initials(p.name);
      r.name.textContent = displayName(p);
      r.info.textContent = info(p);
    }
    for (const [id, { marker }] of icons) {
      if (members.has(id)) continue;
      marker.remove();
      icons.delete(id);
      rows.delete(id);
    }
    const lis = all.map((p) => rows.get(p.id)!.li);
    if (lis.length !== list.children.length || lis.some((li, i) => li !== list.children[i])) list.replaceChildren(...lis);
    const silent = new Set([...on, ...unreadable].filter((id) => id !== s.id && !members.has(id))).size;
    pill.textContent = `Live · ${!connected ? "connecting…" : `${gpsLost ? "no GPS" : members.size}${silent ? ` · ${silent} not sharing` : ""}`}`;
    pill.dataset.ok = String(connected && !gpsLost);
    const rough = latest ? roughness(latest) : "";
    status.textContent = [
      ...(!connected ? ["No connection: trying again. Others see your last position."] : []),
      ...(gpsLost ? ["No GPS position. Check that location is allowed for this site."] : []),
      ...(rough ? [`Your position is only good to ${rough}, and the others see that. On a phone, allow precise location for this browser.`] : []),
      ...(silent ? [`${silent} in the group without showing a position.`] : []),
      `Ends ${formatEnd(s.until)}, or for you when you stop.`,
    ].join(" ");
    if (detail?.body.isConnected) {
      const p = members.get(detail.id);
      detail.body.replaceChildren(...(p ? facts(p) : [h("p", {}, "No longer sharing.")]));
    }
  }

  function facts(p: Member): Node[] {
    const me = members.get(s.id);
    const course = steadyCourse(p);
    const way = me && p.id !== s.id ? leg([me.lon, me.lat], [p.lon, p.lat]) : null;
    const age = Date.now() - p.at;
    const rows: [string, string][] = [
      ["Speed", p.speed === null ? "Unknown" : formatSpeed(p.speed)],
      ["Course over ground", course === null ? "–" : formatCourse(course)],
      ["Position", formatLatLon(p.lat, p.lon)],
      ...(roughness(p) ? ([["Accuracy", `Only ${roughness(p)}`]] as [string, string][]) : []),
      ...(way ? ([["From you", `${formatDistance(way.m)} · ${formatCourse(way.course)}`]] as [string, string][]) : []),
      ["Updated", age < FRESH_MS ? "Less than a minute ago" : formatAge(age)],
    ];
    return [h("dl", { className: "sun-times" }, ...rows.flatMap(([k, v]) => [h("dt", {}, k), h("dd", {}, v)]))];
  }

  function openMember(id: string) {
    const p = members.get(id);
    if (!p) return;
    detail = { id, body: h("div") };
    const show = () => {
      const now = members.get(id);
      closeSheet();
      if (now) map.easeTo({ center: [now.lon, now.lat], zoom: Math.max(map.getZoom(), 13) });
    };
    openSheet(displayName(p), detail.body, h("div", { className: "row" }, button("Show on map", show, "primary"), button("Everyone", openList)));
    render();
  }

  function openList() {
    const stopButton = button("Stop sharing", () => void stop(), "danger");
    openSheet(
      "Live location",
      list,
      status,
      ...linkRow(linkUrl(location.origin + location.pathname, s)),
      h("div", { className: "hint" }, "Anyone with this link can join and see everyone here. Keep this page open: sharing pauses when your phone locks or you switch apps. If you close it, the others keep seeing your last position until the group ends, unless you stop sharing first. Not a safety device."),
      h("div", { className: "row" }, stopButton),
    );
    render();
  }

  const events: LiveEvents = {
    position(p) {
      if (p.id === s.id || p.t <= (members.get(p.id)?.t ?? 0)) return; // our own, from before; or an old one again
      unreadable.delete(p.id);
      members.set(p.id, { ...p, at: Math.min(p.t, Date.now()) });
      render();
    },
    unreadable(id) {
      unreadable.add(id);
      render();
    },
    gone(id) {
      unreadable.delete(id);
      if (id !== s.id) members.delete(id);
      render();
    },
    on(ids) {
      on = ids;
      render();
    },
    connected(yes) {
      connected = yes;
      render();
    },
    over(why) {
      close();
      onOver(why);
    },
  };
  const socket = openLive(s, s.token, events);

  const own = (p: Position) => {
    latest = p;
    members.set(s.id, { ...p, at: p.t });
    render();
    maybeSend();
  };
  const maybeSend = () => {
    if (!latest || (sent && latest.t <= sent.t)) return;
    const since = sent ? latest.t - sent.t : Infinity;
    const moved = !sent || (latest.speed ?? 0) > STILL_SPEED || leg([sent.lon, sent.lat], [latest.lon, latest.lat]).m > STILL_M;
    if (since < (moved ? SEND_MS - 500 : SEND_STILL_MS - SEND_MS)) return;
    sent = latest;
    void socket.send(latest);
  };
  const stopGps = followGps(
    (f) => {
      gpsLost = false;
      own(toPosition(s, f));
    },
    (e) => {
      gpsLost = e.code === e.PERMISSION_DENIED || Date.now() - (latest?.t ?? 0) > FRESH_MS;
      render();
    },
  );
  const releaseScreen = keepScreenOn();
  const tick = setInterval(() => {
    if (Date.now() >= s.until) return events.over("ended"); // also without a connection
    maybeSend();
    render(); // ages
  }, SEND_MS);
  if (first) own(first);
  render();

  let closed = false;
  /** Off the map, and no more positions. False if that was done already. */
  function tearDown() {
    if (closed) return false;
    closed = true;
    clearInterval(tick);
    stopGps();
    releaseScreen();
    for (const { marker } of icons.values()) marker.remove();
    pill.remove();
    if (list.isConnected || detail?.body.isConnected) closeSheet();
    return true;
  }
  /** The server ended it. */
  function close() {
    if (tearDown()) void socket.leave();
  }
  async function stop() {
    if (!tearDown()) return;
    onStop();
    setLeaving(s, true); // in case the page is closed before the server has answered
    if (await socket.leave()) setLeaving(s, false);
    else {
      void takeBack(s);
      openSheet("Sharing stopped", h("p", {}, `This device no longer sends your location. With no connection we couldn't tell the others yet, so they may still see your last position. We keep trying while FishTopo is open; without that, they see it until ${formatEnd(s.until)}.`));
    }
  }
  let onStop = () => {};
  return {
    link: s as LiveLink,
    token: s.token,
    openList,
    close,
    stop,
    set onStop(f: () => void) {
      onStop = f;
    },
    /** Bring everyone into view. */
    showAll() {
      const b = new LngLatBounds();
      for (const p of members.values()) b.extend(new LngLat(p.lon, p.lat));
      if (!b.isEmpty()) map.fitBounds(b, { padding: 80, maxZoom: 13 });
    },
  };
}

const toPosition = (s: Session, f: Fix & { speed: number | null; course: number | null }): Position => {
  const round = (v: number, d: number) => Number(v.toFixed(d));
  return {
    id: s.id,
    name: s.name,
    lat: round(f.lat, 5),
    lon: round(f.lon, 5),
    t: f.t,
    speed: f.speed === null ? null : round(f.speed, 2),
    course: f.course === null ? null : round(f.course, 0),
    accuracy: Number.isFinite(f.accuracy) ? Math.ceil(f.accuracy) : null,
  };
};

/** The first position, which makes the browser ask for permission; nothing is sent before it's here. */
function firstFix(): Promise<Fix & { speed: number | null; course: number | null }> {
  return new Promise((done, fail) => {
    const stop = followGps(
      (f) => (finish(), done(f)),
      (e) => e.code === e.PERMISSION_DENIED && (finish(), fail(new Error("Location is blocked for this site. Allow it in your browser's settings, then try again."))),
    );
    const timer = setTimeout(() => (finish(), fail(new Error("Couldn't find your position. Try again with a clear view of the sky."))), FIRST_FIX_MS);
    const finish = () => {
      clearTimeout(timer);
      stop();
    };
  });
}

/** Handles links to a group and goes on sharing after a reload. Returns the Live button's action. */
export function wireLive(map: MlMap): () => void {
  let running: ReturnType<typeof runSession> | null = null;

  /** The saved group may be another by now, joined in another tab: that one stays. */
  const forget = (s: Session) => {
    running = null;
    if ((savedSession() ?? s).token === s.token) save("localStorage", SESSION_KEY, null);
    save("sessionStorage", HERE_KEY, null);
  };
  /** Another tab took over: as the same member, or by joining another group or leaving this one. */
  const takenOver = (token: string) => {
    running = null;
    save("sessionStorage", HERE_KEY, null);
    const goesOn = savedSession()?.token === token;
    openSheet("Live location", h("p", {}, goesOn ? "Sharing goes on in another tab or window." : "This tab stopped sharing: you left this group in another tab or window."));
  };
  /** One group per device. A tab that slept through the change would otherwise go back to sharing with the old group. */
  const checkTaken = (leftToo: boolean) => {
    const now = savedSession();
    if (!running || now?.token === running.token || (!now && !leftToo)) return; // none saved: storage may be blocked
    const { token } = running;
    running.close();
    takenOver(token);
  };
  window.addEventListener("storage", (ev) => ev.key === SESSION_KEY && checkTaken(true));
  document.addEventListener("visibilitychange", () => checkTaken(false));

  const run = (s: Session, first: Position | null) => {
    running?.close();
    save("localStorage", SESSION_KEY, JSON.stringify(s));
    save("sessionStorage", HERE_KEY, s.secret);
    running = runSession(map, s, first, (why) => {
      if (why === "replaced") return takenOver(s.token);
      forget(s);
      openSheet("Live location", h("p", {}, why === "full" ? "This group is full (20 people)." : "The group's time is up. Nobody sees your location any more."));
    });
    running.onStop = () => forget(s);
  };

  /** The form to start a group, or to join the one of a link. */
  const openForm = (link: LiveLink | null) => {
    const current = savedSession(); // maybe in another tab
    const name = h("input", { type: "text", maxLength: MAX_NAME, value: load("localStorage", NAME_KEY) ?? "", required: true });
    name.setAttribute("autocomplete", "nickname");
    const hours = HOURS.map((n) => h("input", { type: "radio", name: "hours", value: String(n), checked: n === 8 }));
    const message = h("div", { className: "message", hidden: true, role: "alert" });
    const go = h("button", { type: "submit", className: "primary" }, link ? "Join and share" : "Start sharing");
    const say = (text: string) => {
      message.textContent = text;
      message.hidden = false;
    };
    const form = h(
      "form",
      { className: "mark-form" },
      h("div", {}, link
        ? `Share your location with this group? You'll see each other live on the map until ${formatEnd(link.until)}, or until you stop.`
        : "Friends who open your link see you live on the map, and you see them."),
      h("label", {}, "Your name or handle", name),
      ...(link ? [] : [h("div", { className: "types", role: "radiogroup", ariaLabel: "How long" }, ...hours.map((i) => h("label", {}, i, `${i.value} hours`)))]),
      ...(link && (running || (current && current.secret !== link.secret)) ? [h("div", { className: "message" }, "You'll leave the group you're in now.")] : []),
      message,
      h("div", { className: "row" }, go, button(link ? "Not now" : "Cancel", () => (link && clearHash(), closeSheet()))),
      h("div", { className: "hint" }, "Everyone with the link sees your name, position and speed. They're encrypted: we can't read them. Sharing works while this page is open and the screen is on. Not a safety device."),
    );
    form.onsubmit = async (ev) => {
      ev.preventDefault();
      const as = cleanName(name.value);
      if (!as) return say("Enter a name first.");
      if (!("geolocation" in navigator)) return say("This browser can't give your location.");
      save("localStorage", NAME_KEY, as);
      go.disabled = true;
      message.hidden = true;
      go.textContent = "Finding your position…";
      try {
        const fix = await firstFix();
        if (!form.isConnected) return; // closed meanwhile: that's a no
        const to = link ?? newLink(Number(hours.find((i) => i.checked)?.value ?? 8), Date.now());
        if (to.until <= Date.now()) return openEnded();
        const before = savedSession();
        const same = before?.secret === to.secret && before.until === to.until;
        const s: Session = { secret: to.secret, until: to.until, ...(same ? { id: before.id, token: before.token } : await newMember()), name: as };
        if (running) await running.stop();
        else if (before && !same) void takeBack(before); // closed, or in another tab
        run(s, toPosition(s, fix));
        if (link) {
          clearHash();
          closeSheet();
          setTimeout(() => running?.showAll(), 1500); // the others' positions come right after connecting
        } else running?.openList();
      } catch (e) {
        say(e instanceof Error ? e.message : String(e));
      } finally {
        go.disabled = false;
        go.textContent = link ? "Join and share" : "Start sharing";
      }
    };
    openSheet(link ? "Join live location" : "Share live location", form);
  };
  const openEnded = () => {
    clearHash();
    openSheet("Live location", h("p", {}, "This group has ended. Ask for a new link."));
  };
  /** Joined: the link is in the group's list from now on, not in the address bar. */
  const clearHash = () => history.replaceState(null, "", location.pathname + location.search);

  /** A link to a group in the address: ask, never join by itself. */
  const fromAddress = () => {
    const link = parseLink(location.hash);
    if (!link) return location.hash.startsWith("#live=") && (clearHash(), openSheet("Live location", h("p", {}, "This link is incomplete. Ask for it again.")));
    if (link.until <= Date.now()) return openEnded();
    if (running?.link.secret === link.secret) return clearHash(), running.openList();
    openForm(link);
  };

  const saved = savedSession();
  if (!saved) save("localStorage", SESSION_KEY, null);
  else if (load("sessionStorage", HERE_KEY) === saved.secret) run(saved, null);
  for (const s of leavingGroups()) void takeBack(s);
  fromAddress();
  addEventListener("hashchange", fromAddress);

  return () => {
    if (running) return running.openList();
    // The form for a link was closed without an answer: this button must not start another group instead.
    if (parseLink(location.hash)) return void fromAddress();
    // Sharing was on when the page was closed: going on takes a tap.
    const last = savedSession();
    if (!last) return openForm(null);
    openSheet(
      "Live location",
      h("div", {}, `You were sharing with a group that runs until ${formatEnd(last.until)}. The others may still see your last position.`),
      h("div", { className: "row" }, button("Share again", () => (run(last, null), running?.openList()), "primary"), button("Leave group", () => void leaveSaved(last), "danger")),
    );
  };

  async function leaveSaved(last: Session) {
    forget(last);
    const text = h("p", {}, "Taking your position off the map…");
    openSheet("Live location", text);
    const slow = setTimeout(() => {
      text.textContent = `No connection yet, so the others may still see your last position. We keep trying while FishTopo is open; without that, they see it until ${formatEnd(last.until)}.`;
    }, 5000);
    await takeBack(last);
    clearTimeout(slow);
    text.textContent = "You've left the group. Nobody there sees your position any more.";
  }
}
