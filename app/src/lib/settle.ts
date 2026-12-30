/** Which positions to leave out while the GPS finds itself again (ADR-105): for some seconds after the screen was
 * locked, a phone gives positions tens of metres off, first one side, then the other. */
import { leg } from "./geo";
import type { Fix } from "./live";

const GOOD_M = 12; // at the start: this good is taken at once
const WAKE_MS = 4_000; // after a lock at least this long, however good it claims to be
const MOST_MS = 20_000; // then it's taken as it is; on a real phone it took up to 12 s
const ROUGHER = 3; // times as rough as lately: it has lost its way, lock or not
const CALM = 3; // positions in a row without a jump
const WALK_MS = 3; // m/s: a step up to this speed is never a jump

export class Settler {
  private from: number | null = null; // the first position since the start, or since the lock
  private waiting = true;
  private woken = false;
  private calm = 0;
  private last: Fix | null = null;
  private accuracy = 0; // as it was lately; 0: not known yet
  private speed = NaN; // before the lock

  /** The screen is on again. */
  wake() {
    this.woken = this.accuracy > 0;
    this.waiting = true;
    this.from = this.last = null;
    this.calm = 0;
  }

  /** Whether to leave this position out. `own`: the device's speed; `speed`: that, or one worked out; NaN: not known. */
  settling(f: Fix, own: number, speed: number): boolean {
    if (!this.waiting && f.accuracy > Math.max(GOOD_M, ROUGHER * this.accuracy)) this.wake();
    if (this.waiting) {
      this.from ??= f.t;
      const waited = f.t - this.from;
      if (!this.woken) this.waiting = f.accuracy > GOOD_M && waited < MOST_MS;
      else {
        const known = [own, this.speed].filter((v) => !Number.isNaN(v));
        const most = known.length ? Math.max(WALK_MS, 2 * Math.max(...known)) : Infinity;
        const s = this.last ? (f.t - this.last.t) / 1000 : 0;
        const jump = s > 0 && leg([this.last!.lon, this.last!.lat], [f.lon, f.lat]).m / s > most;
        this.calm = jump ? 0 : this.calm + 1;
        const good = f.accuracy <= Math.max(GOOD_M, 1.3 * this.accuracy);
        this.waiting = !(good && waited >= WAKE_MS && this.calm >= CALM) && waited < MOST_MS;
      }
      this.last = f;
      if (this.waiting) return true;
      this.accuracy = f.accuracy; // maybe rougher from now on
    }
    this.accuracy = this.accuracy ? 0.9 * this.accuracy + 0.1 * f.accuracy : f.accuracy;
    this.speed = speed;
    return false;
  }
}
