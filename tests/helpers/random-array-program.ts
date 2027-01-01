// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9480) Random programs with arrays in fields, variables, parameters, patterns and other arrays. Each scenario makes its own arrays,
// so what one does with them says nothing about those of another.

import { type SeededPick, seededPick } from "./seeded-pick.js";

const INT32 = ["0", "1", "-1", "7", "2147483647", "-2147483648", "(3 | 0)"];
const NUMBER = [...INT32, "-0", "NaN", "0.5", "2147483648", "1e300", "-Infinity"];
/** (#10720) Numbers by operations that give no fraction, and mostly int32s. */
const COMPUTED = ["big * 32768", "big * -32768", "big * 32768 - one", "zero * -1", "zero % zero", "infinite"];
const WHOLE = [...INT32, "one", "one * 7", "one + 41", ...COMPUTED];
const VALUE = [...NUMBER, "null", "undefined", "'s'", "true", "new P(1, 2)", "[1, 2]"];
const KEYS = ["0", "1", "2", "3", "-1", "0.5", "-0", "NaN", "undefined", "9", "4000000000"];

const PARTS = ["", "1", "-2", "0, 2", "1, -1", "h.n, 3", "NaN, 9", "2, 1"];

const PRELUDE = `
var one = "x".length, zero = one - one, big = 65536 * one, infinite = big;
for (var square = 0; square < 6; square++) infinite *= infinite;
function P(x, y) { this.x = x; this.y = y; }
function show(v) {
  if (v === null) return "null";
  if (typeof v === "number") return v === 0 && 1 / v < 0 ? "-0" : String(v);
  if (typeof v === "object") return "object";
  return typeof v + String(v);
}
function tried(f) { try { return f(); } catch (e) { return e instanceof TypeError ? "TypeError" : "error"; } }
`;

/** What a function does in the middle of a visit: the values that it gets, and what it changes. */
const VISITORS = [
  "(each, i) => log.push(show(each) + i) % 2",
  "(each) => each > 0",
  "(each, i, all) => (all.length < 6 && all.push(each), i > 1)",
  "function (each) { return each === null || each !== each; }",
];
const VISITS = ["every", "filter", "find", "findIndex", "forEach", "some"];

/** True in `share` of ten picks. */
const often = (of: SeededPick, share: number): boolean => of([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]) < share;

function scenario(id: number, of: SeededPick, pools: readonly (readonly string[])[]): string {
  const pool = of(pools);
  const literal = (): string => {
    const elements = Array.from({ length: of([0, 1, 2, 3, 4, 5]) }, () => of(pool));
    const hole = often(of, 1) ? "1, , 2" : undefined;
    return `[${hole ?? elements.join(", ")}]`;
  };
  const counted = (): string =>
    `Array.from({ length: ${of(["0", "3", "2.5", "h.n + 1"])} }, function (_, i) { return ${of(["i", "i * 1.5", "h.n", "show(i)"])}; })`;
  const other = of([literal, literal, literal, () => "null", () => "undefined", () => "new Array(3)"]);
  const places = [`h.a`, `h.b`, `v`, `g(h)`, `id${id}(v)`, `rows[0]`, `(h.n ? h.a : v)`];
  // Under the largest key the array gets too long to visit every element.
  const short = (place: string): string => `(${place}.length < 99 ? ${place} : [1, 2])`;
  const read = (place: string): string[] => [
    `log.push(tried(function () { return ${place}.length; }));`,
    `for (var i = 0; i < 4; i++) log.push(tried(function () { return show(${place}[i]); }));`,
    `log.push(tried(function () { return show(${place}[${of(KEYS)}]); }));`,
    `log.push(tried(function () { var [p, , q] = ${place}; return show(p) + show(q); }));`,
    `log.push(tried(function () { return parts${id}(${place}); }));`,
    `tried(function () { var n = 0; for (var each of ${place}) if (n++ < 9) log.push(show(each)); else break; });`,
    `log.push(tried(function () { return ${short(place)}.map(function (each, i) { return show(each) + i; }).join("+"); }));`,
    `log.push(tried(function () { var m = ${short(place)}.map(function (each, i) { return i / 2; }); return show(m[1]) + m.length; }));`,
    `log.push(tried(function () { return show(${short(place)}.${of(VISITS)}(${of(VISITORS)})); }));`,
    `log.push(tried(function () { return ${short(place)}.reduce((sum, each, i) => sum + show(each) + i, "") }));`,
    `log.push(tried(function () { return show(${short(place)}.reduce((sum, each) => sum + each)); }));`,
    `log.push(tried(function () { var c = ${short(place)}.filter(${of(VISITORS)}); c.push(${of(pool)}); return show(c[0]) + show(c[1]) + c.length; }));`,
    `log.push(tried(function () { return show(${short(place)}.includes(${of(pool)})) + ${short(place)}.indexOf(${of(pool)}, ${of(["0", "1", "-2", "NaN"])}); }));`,
    `log.push(tried(function () { var c = ${short(place)}.concat(${short(of(places))}, ${of(pool)}); return show(c[1]) + show(c[c.length - 1]) + c.length; }));`,
    `log.push(tried(function () { return ${short(place)}.join(${of(["", "'-'", "undefined", "''"])}); }));`,
    `log.push(tried(function () { return show(${short(place)}.slice(${of(PARTS)})[0]); }));`,
    `log.push(tried(function () { var c = [...${short(place)}, ${of(pool)}]; c[0] = ${of(pool)}; return show(c[0]) + show(c[1]) + c.length; }));`,
    `log.push(typeof ${place}, Array.isArray(${place}), !${place}, ${place} === v, ${place} == null, ${place} === h.a);`,
  ];
  const change = (place: string): string[] => [
    `tried(function () { h.a = [...${short("h.a")}, ${of(pool)}]; });`,
    `tried(function () { v = ${short(place)}.slice(${of(PARTS)}); });`,
    `tried(function () { ${place}[${of(KEYS)}] = ${of(pool)}; });`,
    `log.push(tried(function () { return ${place}.push(${of(pool)}); }));`,
    `log.push(tried(function () { return show(${place}.pop()); }));`,
    `tried(function () { ${place}.length = ${of(["0", "1", "5"])}; });`,
    `tried(function () { ${place}[0]++; });`,
    `tried(function () { for (var each of ${place}) if (${place}.length < 6) ${place}.push(each); else break; });`,
  ];
  const isChanged = often(of, 4);
  const steps = Array.from({ length: 7 }, () => {
    const place = of(places);
    const step = isChanged && often(of, 5) ? of(change(place)) : of(read(place));
    return often(of, 1) ? `h.a = ${of([() => "v", literal, counted])()};` : step;
  });
  return `
function H${id}(n) { this.n = n; this.a = ${literal()}; this.b = ${other()}; }
function id${id}(x) { return x; }
function parts${id}([p, q]) { return show(q) + show(p); }
function run${id}(n) {
  function g(o) { return o.${of(["a", "b"])}; }
  var log = [], h = new H${id}(n), v = ${of([() => "h.a", literal, other, counted])()}, rows = [${of(["h.a", "v", literal()])}, ${literal()}];
  ${steps.join("\n  ")}
  log.push(rows.length, tried(function () { return show(rows[1][0]); }));
  return log.join();
}`;
}

/** The program's \`test()\` gives a string. */
export function randomArrayProgram(seed: number, count = 10, pools = [INT32, INT32, NUMBER, VALUE]): string {
  const of = seededPick(seed);
  const scenarios = Array.from({ length: count }, (_, id) => scenario(id, of, pools));
  const runs = scenarios.map((_, id) => `run${id}(0) + "/" + run${id}(1)`);
  return `${PRELUDE}${scenarios.join("\n")}\nfunction test() { return [${runs.join(", ")}].join("\\n"); }`;
}

/** (#10720) The same with arrays of numbers that are mostly int32s. */
export const randomWordArrayProgram = (seed: number, count = 10): string => randomArrayProgram(seed, count, [WHOLE]);
