/** The device's position as it moves, and the screen kept on meanwhile: for the
 * user's own marker (ADR-102), live sharing (ADR-082) and recording (ADR-094). */
import { type Fix, speedAndCourse } from "../lib/live";
import { CHECK_MS, ownTooSlow } from "../lib/motion";
import { Settler } from "../lib/settle";

const ASK_AFTER_MS = 25_000; // without news
const ASK_EVERY_MS = 5_000;

/** `speed`, `course`: the device's own, or worked out from earlier fixes. `own`: only what the device gave,
 * and only while its speed can be believed.
 * `settling`: the GPS is still finding itself; not for a track. */
export interface Moving extends Fix {
  speed: number | null;
  course: number | null;
  own: { speed: number; course: number }; // NaN: not given
  settling: boolean;
}

interface Follower {
  onFix: (f: Moving) => void;
  onError: (e: GeolocationPositionError) => void;
}
/** Told of everything without keeping the GPS on. */
interface Observer {
  started(): void;
  fix(f: Moving): void;
  stopped(): void;
}
const followers = new Set<Follower>();
const observers = new Set<Observer>();
let gps: { again(): void; stop(): void } | null = null;

export const observeGps = (o: Observer) => void observers.add(o);

/** Follows the GPS, until the function it returns is called. All share one watch, on while anyone follows. */
export function followGps(onFix: Follower["onFix"], onError: Follower["onError"]) {
  const me: Follower = { onFix, onError };
  followers.add(me);
  if (gps) gps.again(); // so that a newcomer needn't wait until the device moves
  else {
    gps = watchGps();
    for (const o of observers) o.started();
  }
  return () => {
    if (!followers.delete(me) || followers.size) return;
    gps?.stop();
    gps = null;
    for (const o of observers) o.stopped();
  };
}

function watchGps() {
  const options = { enableHighAccuracy: true, maximumAge: 0 };
  let recent: (Fix & { own: number })[] = []; // settled ones
  const settler = new Settler();
  let last = Date.now();
  let stopped = false; // an answer asked for by `ask` can still come after that
  const got = ({ coords: c }: GeolocationPosition) => {
    if (stopped) return;
    const f: Fix = { lat: c.latitude, lon: c.longitude, t: Date.now(), accuracy: c.accuracy };
    last = f.t;
    recent = recent.filter((r) => f.t - r.t < 30_000);
    const given = (v: number | null) => (v !== null && v >= 0 ? v : NaN); // some give -1 for unknown
    const said = { ...f, own: given(c.speed) };
    const wrong = ownTooSlow(recent, said);
    const own = wrong ? { speed: NaN, course: NaN } : { speed: said.own, course: given(c.heading) };
    const motion = wrong ? speedAndCourse({ speed: null, heading: null }, recent.filter((r) => f.t - r.t <= CHECK_MS), f) : speedAndCourse(c, recent, f);
    const moving: Moving = { ...f, ...motion, own, settling: settler.settling(f, own.speed, motion.speed ?? NaN) };
    if (!moving.settling) recent.push(said);
    for (const o of observers) o.fix(moving);
    for (const x of [...followers]) if (followers.has(x)) x.onFix(moving);
  };
  const failed = (e: GeolocationPositionError) => {
    if (!stopped) for (const x of [...followers]) if (followers.has(x)) x.onError(e);
  };
  let watch = navigator.geolocation.watchPosition(got, failed, options);
  const again = () => {
    navigator.geolocation.clearWatch(watch);
    watch = navigator.geolocation.watchPosition(got, failed, options);
  };
  // Some browsers report only changes: ask, so that someone at anchor doesn't look lost.
  const ask = setInterval(() => {
    if (Date.now() - last >= ASK_AFTER_MS) navigator.geolocation.getCurrentPosition(got, failed, { ...options, timeout: 20_000 });
  }, ASK_EVERY_MS);
  // iOS can leave a watch dead after the phone was locked.
  const onVisible = () => {
    if (document.visibilityState !== "visible") return;
    settler.wake();
    again();
  };
  document.addEventListener("visibilitychange", onVisible);
  return {
    again,
    stop() {
      stopped = true;
      navigator.geolocation.clearWatch(watch);
      clearInterval(ask);
      document.removeEventListener("visibilitychange", onVisible);
    },
  };
}

/** Keeps the screen on, since a locked phone stops the page. Browsers let go when the page is hidden. */
export function keepScreenOn() {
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
