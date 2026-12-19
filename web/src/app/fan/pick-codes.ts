import type { CodeCandidate } from '../core/models';

/**
 * Picks the code for each recorded button.
 *
 * Usually that is simply the code heard most often. But many remotes also send
 * a frame that is the same for every button (when the button is released, say),
 * and in a short press it can be heard as often as the real one. Such a frame
 * gives itself away by turning up as the lesser signal in another button's
 * recording, so a top code that does is passed over for the next strong one.
 */
export function pickCodes<K>(heard: Map<K, CodeCandidate[]>): Map<K, CodeCandidate> {
  const lesserElsewhere = (code: string, self: K) =>
    [...heard].some(
      ([slot, candidates]) =>
        slot !== self && candidates.slice(1).some((c) => c.code === code),
    );
  const picked = new Map<K, CodeCandidate>();
  for (const [slot, candidates] of heard) {
    const [top, ...rest] = candidates;
    if (!top) continue;
    const better = lesserElsewhere(top.code, slot)
      ? rest.find((c) => c.seen * 2 >= top.seen && !lesserElsewhere(c.code, slot))
      : undefined;
    picked.set(slot, better ?? top);
  }
  return picked;
}
