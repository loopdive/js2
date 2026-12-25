// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9351) Domains outside ASCII (UTS 46, RFC 3492). */

/** RFC 3492: the letters after `xn--` that spell `label`. */
function punycode(label: string): string {
  const points = Array.from(label, (character) => character.codePointAt(0)!);
  const basic = points.filter((point) => point < 128);
  let output = basic.length > 0 ? `${String.fromCharCode(...basic)}-` : "";
  let next = 128;
  let delta = 0;
  let bias = 72;
  for (let handled = basic.length; handled < points.length; next++, delta++) {
    const smallest = Math.min(...points.filter((point) => point >= next));
    delta += (smallest - next) * (handled + 1);
    next = smallest;
    for (const point of points) {
      if (point < next) delta++;
      if (point !== next) continue;
      let rest = delta;
      for (let base = 36; ; base += 36) {
        const threshold = Math.min(Math.max(base - bias, 1), 26);
        const digit = rest < threshold ? rest : threshold + ((rest - threshold) % (36 - threshold));
        output += String.fromCharCode(digit < 26 ? digit + 97 : digit + 22);
        if (rest < threshold) break;
        rest = Math.floor((rest - threshold) / (36 - threshold));
      }
      handled++;
      let change = Math.floor(delta / (handled === basic.length + 1 ? 700 : 2));
      change += Math.floor(change / handled);
      bias = 0;
      for (; change > 455; bias += 36) change = Math.floor(change / 35);
      bias += Math.floor((36 * change) / (change + 38));
      delta = 0;
    }
  }
  return output;
}

/**
 * `domain` in lower-case ASCII, or null if it is none. Compatibility normalization stands in for the mapping table of
 * UTS 46; its rules for joiners and combining marks are not checked.
 */
export function asciiDomain(domain: string): string | null {
  if (/^[\0-\x7f]*$/.test(domain)) return domain.toLowerCase();
  if (domain.includes("\ufffd")) return null;
  const labels = domain
    .normalize("NFKC")
    .toLowerCase()
    // biome-ignore lint/suspicious/noMisleadingCharacterClass: characters without a shape of their own, one by one
    .replace(/[\u00ad\u034f\u180b-\u180d\u200b\u2060\ufe00-\ufe0f\ufeff]/g, "")
    .split(/[.\u3002]/);
  const isAscii = (label: string): boolean => /^[\0-\x7f]*$/.test(label);
  if (labels.some((label) => label.startsWith("xn--") && !isAscii(label))) return null;
  return labels.map((label) => (isAscii(label) ? label : `xn--${punycode(label.normalize("NFC"))}`)).join(".");
}
