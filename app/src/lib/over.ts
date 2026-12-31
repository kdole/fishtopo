/** How far the map reaches past the visible part of the page, above and below (ADR-110). Safari doesn't say how
 * high its bars are, only how much is left of the screen. A little too far is harmless: it's off the screen. */
const CLOCK = 62; // px, the highest of any iPhone's
const LOWEST_CLOCK = 44;
const SMALL = { height: 700, clock: 20 }; // the iPhone SE, without a notch
const FROM_VERSION = 26; // before that the bars weren't see-through

interface Size {
  width: number;
  height: number;
}

export function over(d: { ua: string; installed: boolean; screen: Size; visible: Size }): { top: number; bottom: number } {
  const none = { top: 0, bottom: 0 };
  const version = /iPhone.* Version\/(\d+).* Safari\//.exec(d.ua)?.[1]; // other browsers there have no "Version"
  if (!version || +version < FROM_VERSION || d.installed || d.visible.width > d.visible.height) return none;
  const hidden = d.screen.height - d.visible.height;
  const small = d.screen.height < SMALL.height;
  const bottom = hidden - (small ? SMALL.clock : LOWEST_CLOCK);
  return bottom > 0 ? { top: small ? SMALL.clock : CLOCK, bottom } : none;
}
