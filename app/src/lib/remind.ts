/** When to ask whether to record, and whether to stop (ADR-105). */

export type Ground = "land" | "water" | null; // null: not known

const MOVING_MS = 0.514; // m/s, 1 kn
const BRIDGE_MS = 18; // 35 kn: over water, a car on a bridge
const DRIVING_MS = 7; // m/s, 16 mph: on land
const SET_OFF_MS = 60_000; // under way this long: ask to record
const SLOW_MS = 20_000; // slower than that for so long: not under way
const ASHORE_MS = 180_000; // on land this long: ask to stop
const DRIVE_MS = 20_000; // driving: sooner
const AGAIN_MS = 60_000; // on land, or on water, this long: may ask the next time
const GAP_MS = 120_000; // the phone was locked

export class TripWatch {
  /** When the user set off on the water, not recording; null: not under way. */
  setOff: number | null = null;
  private place: Ground = null;
  private since = 0; // in that place
  private last = 0;
  private slow: number | null = null;
  private driving: number | null = null;
  private asked = false; // or recorded: once per trip
  private afloat = false; // this recording has been on the water

  next({ t, speed, ground, recording }: { t: number; speed: number | null; ground: Ground; recording: boolean }): "start" | "stop" | null {
    const v = speed ?? 0;
    const gap = this.last > 0 && t - this.last > GAP_MS;
    this.last = t;
    if (ground && ground !== this.place) {
      // Landed while the phone was locked: that was a while ago, most likely.
      this.since = gap && ground === "land" && this.place === "water" ? t - ASHORE_MS + DRIVE_MS : t;
      this.place = ground;
      this.driving = null;
    }
    const here = t - this.since;

    if (recording) {
      this.asked = true;
      this.setOff = null;
      if (this.place === "water" && here >= AGAIN_MS && v < BRIDGE_MS) this.afloat = true;
      if (this.place !== "land" || !this.afloat) return null;
      this.driving = v > DRIVING_MS ? (this.driving ?? t) : null;
      if (here < ASHORE_MS && (this.driving === null || t - this.driving < DRIVE_MS)) return null;
      this.afloat = false; // asked; again after the next time on the water
      return "stop";
    }

    this.afloat = false;
    if (this.place !== "water") {
      this.setOff = null;
      if (this.place === "land" && here >= AGAIN_MS) this.asked = false;
      return null;
    }
    if (gap && !this.asked) this.setOff = null;
    if (v >= MOVING_MS && v < BRIDGE_MS) {
      this.slow = null;
      if (!this.asked) this.setOff ??= t;
    } else {
      this.slow ??= t;
      if (!this.asked && t - this.slow > SLOW_MS) this.setOff = null; // once asked, a stop to fish doesn't end it
    }
    if (this.asked || this.setOff === null || t - this.setOff < SET_OFF_MS) return null;
    this.asked = true;
    return "start";
  }

  /** The location was turned off: what it was doing is over, what was asked stays. */
  stop() {
    this.setOff = this.slow = this.driving = null;
    this.last = 0;
    this.place = null;
    this.afloat = false;
  }
}
