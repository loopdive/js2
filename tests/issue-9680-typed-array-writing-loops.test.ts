// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9680: a loop that writes elements runs on the Numbers alone where all its arrays are typed arrays.
import { describe, expect, it } from "vitest";
import { agreesOnEveryTypedArray, loopsOf } from "./helpers/array-loop-programs.js";

const SLOW = 300_000;

/** Every array, in front of the loop and behind it. */
const EACH = `function text(a) { return a && a.buffer && a.buffer.detached !== true ? Array.prototype.join.call(a, " ") : typeof a; }
function every(loop) { each(function (a, k) { var r; try { r = loop(a, k); } catch (e) { r = e.name; } return r + "/" + text(a); }); }
`;

const ROWS: readonly (readonly [title: string, source: string])[] = [
  [
    "Numbers of every kind",
    `every(function (a) { for (var i = 0; i < a.length && i < 9; i++) a[i] = i * 100.7 - 50; });
every(function (a) { for (var i = 0; i < a.length && i < 9; i++) a[i] = i / 0 - i; });
every(function (a, k) { if (k !== counted) for (var i = 0; i < 3; i++) a[i] = k; });`,
  ],
  [
    "places that the array lacks",
    `every(function (a) { for (var i = -2; i < 7; i++) a[i] = i + 0.5; });
every(function (a) { for (var i = 0; i < 2; i += 0.5) a[i] = i * 8; });
every(function (a) { for (var i = 4294967295; i < 4294967298; i++) a[i] = 5; return a[4294967296]; });
every(function (a) { for (var i = 0; i < 3; i++) a[i] = a[i + 1] * 2; });
every(function (a) { for (var i = 0; i < 3; i++) a[i] = a[i + 1]; });`,
  ],
  [
    "compound writes, swaps and shifts",
    `every(function (a, k) { for (var i = 0; i < a.length && i < 9; i++) a[i] ^= k; });
every(function (a) { for (var i = 0; i < a.length && i < 9; i++) a[i]++; });
every(function (a) { for (var i = 0, j = 4; i < j; i++, j--) { var t = a[i]; a[i] = a[j]; a[j] = t; } });
every(function (a) { for (var i = 1; i < 5; i++) { var v = a[i], j = i - 1; while (j >= 0 && a[j] > v) { a[j + 1] = a[j]; j--; } a[j + 1] = v; } });`,
  ],
  [
    "an element that is told from a NaN",
    `every(function (a) { var last; for (var i = 0; i < 7; i++) { last = a[i]; a[i] = last + 1; } return last; });
every(function (a) { var n = 0; for (var i = 0; i < 7; i++) { if (a[i] === a[i + 1]) n++; a[i] = n; } return n; });
every(function (a) { var n = 0; for (var i = 0; i < 7; i++) { if (a[i] === 1) n++; if (a[i] !== 2) n += 10; if (a[i]) n += 100; a[i] = n; } return n; });
every(function (a) { var n = 0; for (var i = 0; i < 6; i++) { var v = a[i], m = i > 3 ? undefined : null; if (v === m) n++; if (v !== m) n += 10; a[i] = v + 1; } return n; });
every(function (a) { var s = ""; for (var i = 0; i < 7; i++) { s += a[i]; a[i] = 1; } return s; });
every(function (a) { var s = 0; for (var i = 0; i < 7; i++) { s += typeof a[i] === "undefined" ? 1 : 0; a[i] = 1; } return s; });
every(function (a) { var s = 0, m; for (var i = 0; i < 7; i++) { m = i > 2 ? a[i] : 5; if (!(m < 3)) s++; a[i] = m; } return s; });`,
  ],
  [
    "several arrays, views of one buffer and other arrays",
    `var b = new ArrayBuffer(8), bytes = new Uint8Array(b), words = new Uint16Array(b), list = [3, 4, 5], other = new Int8Array(4);
every(function (a) { for (var i = 0; i < 4; i++) { bytes[i * 2] = i + 1; a[i] = words[i]; } return text(words); });
every(function (a) { for (var i = 0; i < 4; i++) { list[i] = i; a[i] = list[i]; } return list.length; });
every(function (a) { for (var i = 0; i < 4; i++) { other[i] = a[i]; a[i] = other[3 - i]; } return text(other); });
every(function (a) { var s = 0; for (var i = 0; i < 3; i++) for (var j = 0; j < 3; j++) { a[j] = i * j; s += a[j] + a.length; } return s; });`,
  ],
];

describe("#9680 loops that write the elements of typed arrays", () => {
  it.each(ROWS)("%s", (_, source) => agreesOnEveryTypedArray(EACH + source), SLOW);

  it.each([
    ["writes a Number", "for (let i = 0; i < 9; i++) a[i] = i;", 2],
    ["changes an element", "for (let i = 0; i < 9; i++) a[i] = a[i + 1] * 2;", 2],
    ["swaps two", "for (let i = 0; i < 9; i++) { const t = a[i]; a[i] = a[i + 1]; a[i + 1] = t; }", 2],
    [
      "keeps an element for the code behind it",
      "let k = 0; for (let i = 0; i < 9; i++) { k = a[i]; a[i] = k * 2; } s = k;",
      1,
    ],
    ["compares two elements for equality", "for (let i = 0; i < 9; i++) if (a[i] === a[i + 1]) a[i] = 1;", 1],
    ["writes what may be no Number", "for (let i = 0; i < 9; i++) a[i] = String(i);", 1],
  ] as const)(
    "a loop that %s",
    async (_, body, loops) => expect(await loopsOf(body, `out += new Uint8Array(2)[0];`)).toBe(loops),
    SLOW,
  );
  it(
    "a program without typed arrays has no second loop",
    async () => expect(await loopsOf("for (let i = 0; i < 9; i++) a[i] = i;")).toBe(1),
    SLOW,
  );
});
