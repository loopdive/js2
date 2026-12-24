// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8624) Random functions that call string methods on receivers of every kind and answer a number that depends on each
// answer and its type.

type Pick = <T>(choices: readonly T[]) => T;

/** One byte a unit, two bytes a unit, empty, and (`rope`) a concatenation made at run time. */
const TEXTS = [
  '"abcabc"',
  '"hello world"',
  '""',
  '" \\t trim me  "',
  '"漢字かな漢"',
  '"straße äöü"',
  '"a,b,,c,"',
  '"1.5"',
  "rope",
];
const NEEDLES = ['"b"', '"l"', '"漢"', '""', '"abc"', '","', "1", "undefined", "n", "t"];
const PLACES = [
  "0",
  "1",
  "i",
  "-1",
  "i - 2",
  "1.7",
  "NaN",
  "undefined",
  "1e10",
  "-Infinity",
  "t.length - 1",
  '"2"',
  "null",
  "o",
];

/** What the functions of a program may find among their strings. */
export const OTHER_RECEIVERS: readonly (readonly string[])[] = [
  [],
  ['["a", "b", "漢"]', "[1, 2]"],
  ['{ charCodeAt: function (at) { return "own" + at; }, trim: function () { return 5; } }'],
  ['new String("abca")'],
  ["7", "null", "undefined", "{}", "true"],
  ["keyed"],
];

/** A program that replaces a method: before the function runs, or (`late`) in the middle of its loop. */
export const REPLACEMENTS: readonly string[] = [
  'String.prototype.charCodeAt = function () { return "new"; };',
  "String.prototype.indexOf = function (x) { return x; };",
  'Object.defineProperty(String.prototype, "includes", { value: function () { return "yes"; }, configurable: true, writable: true });',
  "Object.assign(String.prototype, { trim: function () { return 5; } });",
  "Reflect.set(String.prototype, 'startsWith', function () { return 0; });",
  '"".__proto__.substring = function () { return "sub"; };',
  "Object.getPrototypeOf('').charAt = function (at) { return at; };",
  'String.patch = function () { this.prototype.charCodeAt = function () { return "new"; }; }; String.patch();',
  'Function.prototype.patch = function () { this.prototype.indexOf = function () { return "f"; }; }; String.patch();',
  'String.prototype[["toLower", "Case"].join("")] = function () { return "low"; };',
];

/** The function `name` of `seed`. `replacement` runs in the loop, once. */
export function randomStringFunction(name: string, seed: number, others: readonly string[], replacement = ""): string {
  let state = (seed * 2654435761) >>> 0;
  const pick: Pick = (choices) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return choices[(state >>> 8) % choices.length]!;
  };
  const place = (): string => pick(PLACES);
  const some = (...args: readonly (() => string)[]): string =>
    args
      .slice(0, pick([0, 1, 1, 2, 2]))
      .map((arg) => arg())
      .join(", ");
  const needle = (): string => pick(NEEDLES);
  const receiver = (): string => pick(["s", "s", "t", pick(TEXTS), "a[i % a.length]"]);
  const text = (on: string): string =>
    pick<() => string>([
      () => `${on}.charAt(${some(place)})`,
      () => `${on}.substring(${some(place, place)})`,
      () => `${on}.slice(${some(place, place)})`,
      () => `${on}.substr(${some(place, place)})`,
      () => `${on}.trim()`,
      () => `${on}.toLowerCase()`,
      () => `${on}.toUpperCase()`,
      () => `${on}.concat(${needle()})`,
      () => `${on}.repeat(${pick(["0", "2", "i"])})`,
      () => `${on}.replace("b", "xy")`,
    ])();
  const number = (on: string): string =>
    pick<() => string>([
      () => `${on}.charCodeAt(${some(place)})`,
      () => `${on}.charCodeAt(i)`,
      () => `${on}.indexOf(${needle()}, ${place()})`,
      () => `${on}.indexOf(${needle()})`,
      () => `${on}.lastIndexOf(${needle()}, ${place()})`,
      // The path does not lower the sum of an untyped variable and the length of a literal.
      () => `${on.startsWith('"') ? "a[0]" : on}.length`,
    ])();
  const truth = (on: string): string =>
    pick<() => string>([
      () => `${on}.includes(${some(needle, place)})`,
      () => `${on}.startsWith(${some(needle, place)})`,
      () => `${on}.endsWith(${some(needle, place)})`,
    ])();
  const call = (): string => pick([text, number, truth])(receiver());
  const step = (): string =>
    pick<() => string>([
      () => `see(${call()});`,
      () => `n = n + ${number(receiver())};`,
      () => `n += ${number(receiver())} * 2;`,
      () => `k = k + (${number("t")} | 0) % 97;`,
      () => `if (${pick(["", "!"])}${truth(receiver())}) { k++; } else see(${call()});`,
      () => `see(${truth(receiver())} && ${number(receiver())} >= 0);`,
      () => `t = ${text("t")};`,
      () => `{ const c = ${number(receiver())}; k += c > 97 ? 1 : c === -1 ? 2 : 0; see(c); }`,
      () => `m = ${call()}; see(m); if (m) k++;`,
      () => `see(${text(text("s"))});`,
      () => `m = ${number(receiver())}; if (k % 3 === 1) m = "text"; see(m + 1);`,
    ])();
  const steps = Array.from({ length: pick([2, 3, 4, 5]) }, step);
  if (replacement) steps.splice(pick([0, 1, 2]), 0, `if (i === ${pick([0, 1, 2])}) { ${replacement} }`);
  const table = Array.from({ length: pick([1, 2, 3]) }, () => pick(TEXTS));
  if (others.length > 0) table.push(pick(others));
  return `export function ${name}() {
  let h = 7, n = 0, k = 0, m, rope = "";
  for (let i = 0; i < 40; i++) rope = rope + "ab" + i;
  const o = { valueOf: function () { h = h + 1; return 1; }, toString: function () { h = h + 2; return "b"; } };
  const see = function (v) { const x = typeof v + String(v); for (let j = 0; j < x.length; j++) h = (h * 31 + code(x, j)) % 1000003; };
  ${others.includes("keyed") ? 'const keyed = {}; keyed[["ind", "exOf"].join("")] = function () { return "k"; };' : ""}
  const a = [${table.join(", ")}];
  let t = ${pick(TEXTS)};
  for (let i = 0; i < ${pick([1, 3, 5, 8])}; i++) {
    const s = a[i % a.length];
    try { ${steps.join(" ")} } catch (e) { h = h + (e instanceof TypeError ? 3 : e instanceof RangeError ? 4 : 5); }
    if (t.length > 500) t = "long";
  }
  see(n); see(k); see(t);
  return h;
}
`;
}

/** Tells the units of `x` apart without the methods under test. */
export const STRING_PROGRAM_HELPERS = `function code(x, j) {
  const units = [" \\t.,-:+0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ漢字かなßäöüÄÖÜ$&"][0], c = x[j];
  for (let u = 0; u < units.length; u++) if (units[u] === c) return u + 1;
  return 0;
}
`;
