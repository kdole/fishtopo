/** The device's position as it moves, and the screen kept on meanwhile: for live sharing (ADR-082) and recording (ADR-094). */
import { type Fix, speedAndCourse } from "../lib/live";

const ASK_AFTER_MS = 25_000; // without news
const ASK_EVERY_MS = 5_000;

/** `speed`, `course`: the device's own, or worked out from earlier fixes. `own`: only what the device gave. */
export interface Moving extends Fix {
  speed: number | null;
  course: number | null;
  own: { speed: number; course: number }; // NaN: not given
}

/** Follows the GPS. */
export function followGps(onFix: (f: Moving) => void, onError: (e: GeolocationPositionError) => void) {
  const options = { enableHighAccuracy: true, maximumAge: 0 };
  let recent: Fix[] = [];
  let last = Date.now();
  let stopped = false; // an answer asked for by `ask` can still come after that
  const got = ({ coords: c }: GeolocationPosition) => {
    if (stopped) return;
    const f: Fix = { lat: c.latitude, lon: c.longitude, t: Date.now(), accuracy: c.accuracy };
    last = f.t;
    recent = recent.filter((r) => f.t - r.t < 30_000);
    const given = (v: number | null) => (v !== null && v >= 0 ? v : NaN); // some give -1 for unknown
    onFix({ ...f, ...speedAndCourse(c, recent, f), own: { speed: given(c.speed), course: given(c.heading) } });
    recent.push(f);
  };
  const failed = (e: GeolocationPositionError) => void (stopped || onError(e));
  let watch = navigator.geolocation.watchPosition(got, failed, options);
  // Some browsers report only changes: ask, so that someone at anchor doesn't look lost.
  const ask = setInterval(() => {
    if (Date.now() - last >= ASK_AFTER_MS) navigator.geolocation.getCurrentPosition(got, failed, { ...options, timeout: 20_000 });
  }, ASK_EVERY_MS);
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
