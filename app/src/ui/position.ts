/** The position right now, for a mark (ADR-092): a fresh one, not the last the browser knows. */

const GOOD_M = 12; // take it at once
const SETTLE_MS = 5_000; // the first positions are often rough: wait this long for a good one, then take the best
const GIVE_UP_MS = 25_000;

/** Fails with what to tell the user. After `signal` aborts it never answers. */
export function positionNow(signal: AbortSignal): Promise<GeolocationCoordinates> {
  return new Promise((done, fail) => {
    if (!("geolocation" in navigator)) return fail(new Error("This browser can't give your location."));
    let best: GeolocationCoordinates | null = null;
    const stop = () => {
      navigator.geolocation.clearWatch(watch);
      clearTimeout(settle);
      clearTimeout(giveUp);
    };
    const finish = () => {
      stop();
      if (best) done(best);
      else fail(new Error("No position yet. Try again with a clear view of the sky."));
    };
    let settled = false;
    const watch = navigator.geolocation.watchPosition(
      ({ coords }) => {
        if (signal.aborted) return;
        if (!best || coords.accuracy <= best.accuracy) best = coords;
        if (settled || best.accuracy <= GOOD_M) finish();
      },
      (e) => {
        if (signal.aborted || e.code !== e.PERMISSION_DENIED) return; // others can pass: keep waiting
        stop();
        fail(new Error("Location is off for this site. Allow it in the browser's settings, then try again."));
      },
      { enableHighAccuracy: true, maximumAge: 0 },
    );
    const settle = setTimeout(() => {
      settled = true;
      if (best) finish();
    }, SETTLE_MS);
    const giveUp = setTimeout(finish, GIVE_UP_MS); // also when the question about permission isn't answered
    signal.addEventListener("abort", stop);
  });
}
