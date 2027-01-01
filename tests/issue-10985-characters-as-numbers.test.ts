// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #10985: a text that has at most one code unit by the facts is a number in fields, parameters and comparisons, and its
 * text is made only where a use needs it.
 */
import { describe, expect, it } from "vitest";
import { answerIn, callsIn, compiled, engineAnswerOf, run } from "./helpers/sealed-programs.js";

const TIMEOUT = { timeout: 120_000 };

/** As the parser of json in "Are We Fast Yet"; each method calls itself too, so that no copy of it takes its place. */
const PARSER = `
class Scanner {
  constructor(text) { this.text = text; this.at = -1; this.current = null; this.found = ""; }
  read(n) { if (n > 1) this.read(n - 1); this.at++;
    if (this.at < this.text.length) this.current = this.text.substring(this.at, this.at + 1); else this.current = null; }
  accept(character, n) { if (n > 1) return this.accept(character, n - 1); return this.current === character; }
  isDigit(n) { if (n > 1) return this.isDigit(n - 1); return this.current === "0" || "1" === this.current; }
  isLetter(n) { if (n > 1) return this.isLetter(n - 1); return this.current !== null && this.current >= "a" && this.current <= "z"; }
  kind(n) { if (n > 1) return this.kind(n - 1);
    switch (this.current) { case "{": return 1; case "}": return 2; case "ab": return 9; case "cd": return 7; case "": return 8; default: return 0; } }
  all() {
    for (this.read(2); this.current !== null; this.read(1)) this.found += "" + this.accept(",", 2) + this.isDigit(2) + this.isLetter(2) + this.kind(2);
    return this.found + this.accept(",", 1) + this.isDigit(1) + this.isLetter(1) + this.kind(1);
  }
}
function test() { return ["a,b{0}1é", "", "ab\\ud83d\\ude00"].map((text) => new Scanner(text).all()).join(); }`;

/** Every way of making a character, and every use of one in the field of an instance. */
const USES = `
class Cell { constructor(v) { this.v = v; } }
class Maybe { constructor(v) { this.v = v; this.n = null; this.u = undefined; } }
const TEXTS = ["", "a", "Z", "0", " ", "\\u0000", "\\u007f", "\\u0080", "\\u00ff", "\\u0100", "\\u4e2d", "\\ud83d", "\\ude00", "\\uffff"];
const LONG = ["ab", "a\\u0000", "\\ud83d\\ude00", "null", "undefined"];
function charsOf(s) { const all = []; for (let i = 0; i < s.length; i++) all.push(new Cell(s.charAt(i))); all.push(new Cell(s.charAt(-1)), new Cell(s.charAt(99))); return all; }
function code(s) { let o = ""; for (let i = 0; i < s.length; i++) o += s.charCodeAt(i).toString(36) + "."; return o; }
function compare(a, b) {
  return [a.v === b.v, a.v == b.v, a.v !== b.v, a.v != b.v, a.v < b.v, a.v <= b.v, a.v > b.v, a.v >= b.v].map(Number).join("");
}
function compareText(a, t) {
  return [a.v === t, t == a.v, a.v !== t, t != a.v, a.v < t, a.v <= t, t > a.v, t >= a.v].map(Number).join("");
}
function uses(c) {
  const v = c.v; const map = {}; map[v] = 1; const real = new Map([[v, 2]]);
  return code(v + "|" + v.length + typeof v + v.toUpperCase() + \`\${v}\${v}\` + "q".concat(v) + Object.keys(map) + map[v] + real.get(v)
    + "xa0Z".indexOf(v) + v.charCodeAt(0) + v.charCodeAt(1) + v.codePointAt(0) + JSON.stringify(v) + String(v) + [v, v] + (v ? "t" : "f") + (!v) + (v || "or") + (v && "and") + (v ?? "nullish") + Number(v) + (+v) + parseInt(v, 16) + isNaN(v));
}
function absent(c) {
  return [c.v === null, c.v === undefined, c.v == null, null != c.v, !c.v, c.v ? 1 : 0, typeof c.v, String(c.v), \`\${c.v}\`, c.v ?? "none", c.v || "falsy", c.v?.length, c.v === "a", c.v == "", c.v < "b", c.v > "", c.v >= "\\u0000", c.v <= "z", c.v < 1, c.v >= 0].join();
}
function kindOf(c) { switch (c.v) { case "a": return 1; case "": return 2; case null: return 3; case undefined: return 4; case "ab": return 5; case "\\uffff": return 6; case 0: return 7; case "0": return 8; } return 9; }
function at(s, i) { const c = s[i]; return c; }
function sliced(s, i) { return [s.slice(i, i + 1), s.slice(-1), s.slice(0, 1), s.substr(i, 1), s.substr(-1), s.substring(i + 1, i), s.substring(i), s.at(i), s.at(-1), s[i], s.charAt(i), s.slice(i)].map((t) => t === undefined ? "U" : code(t)).join("/"); }
function report() {
  const out = []; const all = charsOf(TEXTS.join(""));
  for (const a of all) { let line = uses(a); for (const b of all) line += compare(a, b); for (const t of LONG) line += compareText(a, t); line += compareText(a, "a") + compareText(a, "") + compareText(a, "0") + compareText(a, "\\uffff"); out.push(line); }
  const maybe = [null, undefined, "", "a", "0", "b", "\\u0000"].map((v) => new Maybe(v)); maybe.push(new Maybe("abc"[1]), new Maybe("abc"[7]));
  for (const m of maybe) { out.push(absent(m) + kindOf(m)); let l = ""; for (const k of maybe) l += compare(m, k); for (const t of LONG) l += compareText(m, t); out.push(l + compareText(m, "a") + compareText(m, "")); }
  for (const s of ["", "a", "ab", "\\ud83d\\ude00x", "hello"]) for (const i of [-2, -1, -0, 0, 1, 1.5, 4, NaN, 2 ** 32, Infinity]) out.push(sliced(s, i) + String(at(s, i)));
  for (const c of [0, 65, 65.9, -1, 65536 + 66, NaN, Infinity, 2 ** 32 + 67, 128, 255, 256]) { const t = new Cell(String.fromCharCode(c)); out.push(code(t.v) + compareText(t, "A") + compareText(t, "B")); }
  out.push(code(String.fromCharCode()), code(String.fromCharCode(65, 66)), code(String.fromCharCode(...[67])), code(String.fromCharCode(...[67, 68])));
  return out;
}
function test() { return report().join("\\n"); }`;

/** Parameters, results, closures, arrays, generators and iteration of characters. */
const MOVES = `
class Reader {
  constructor(text) { this.text = text; this.i = 0; this.c = text[0]; this.last = undefined; this.stack = []; this.chars = []; }
  next() { this.last = this.c; this.c = this.text[++this.i]; return this.last; }
  peek() { return this.text[this.i + 1]; }
  skip(set) { let n = 0; while (this.c !== undefined && isIn(this.c, set)) { this.next(); n++; } return n; }
  word() { let w = ""; while (this.c !== undefined && this.c !== " ") w += this.next(); return w; }
}
function isIn(c, set) { for (const s of set) if (s === c) return true; return false; }
function isIn2(c, set) { return set.indexOf(c) >= 0 && set.includes(c); }
function digit(c) { return c >= "0" && c <= "9" ? c.charCodeAt(0) - 48 : -1; }
function digit2(c) { return c >= "0" && c <= "9" ? c - "0" : -1; }
function pick(c, d) { return c === d ? c : d; }
function orNull(s, i) { return i < s.length ? s[i] : null; }
function swap(s) { let a = s[0], b = s[1]; [a, b] = [b, a]; return a + b; }
function each(s, f) { let o = ""; for (let i = 0; i < s.length; i++) o += f(s[i], i); return o; }
function* letters(s) { for (let i = 0; i < s.length; i++) yield s[i]; }
function counted(s) { const n = {}; for (const c of s) n[c] = (n[c] || 0) + 1; return JSON.stringify(n); }
function reversed(s) { let r = ""; for (let i = s.length - 1; i >= 0; i--) r += s.charAt(i); return r; }
function caught(s) { try { throw s[1]; } catch (e) { return e === "b" ? "B" + e : String(e); } }
function dflt(c = "x") { return c === "x" ? 1 : 2; }
function args() { return arguments[0] === "a" ? arguments.length : arguments[0]; }
function loop(s) { let c = s.charAt(0), i = 0, o = ""; do { o += c === "b" ? "." : c; c = s.charAt(++i); } while (c !== ""); return o; }
function loop2(s) { let c, i = 0, o = 0; while ((c = s[i++])) { o = o * 3 + (c === "a" ? 1 : c === "b" ? 2 : 0); } return o; }
function ternary(s, f) { const c = f ? s[0] : f === 0 ? null : "xyz"; return c === "a" ? 1 : c === "xyz" ? 2 : c === null ? 3 : 4; }
function test() {
  const r = new Reader("ab  cd1 \\u00e92x"); const out = [];
  while (r.c !== undefined) { out.push(r.word(), r.skip(" "), r.peek(), r.last, r.i); r.stack.push(r.c); r.chars.push(r.last); }
  out.push(JSON.stringify(r.stack), JSON.stringify(r.chars), r.stack.length);
  out.push([..."a1b2c3"].map(digit).join(), [..."a1b2c3"].map(digit2).join(), isIn("b", "abc"), isIn2("b", "abc"), isIn2("", "abc"), isIn("x", "abc"));
  out.push(pick("ab"[0], "b"), pick("ab"[1], "b"), orNull("ab", 1), orNull("ab", 2), swap("xy"), each("abc", (c, i) => c + i), each("aba", (c) => c === "a" ? "-" : "+"));
  out.push([...letters("h\\u00e9!")].join("_"), counted("hello\\u4e2d"), reversed("stressed"), caught("abc"), caught("a"), dflt(), dflt("xy"[0]), dflt("xy"[1]), dflt("xy"[2]));
  out.push(args("abc"[0], 1), args("abc"[1]), loop("abcb"), loop(""), loop2("abcab"), ternary("abc", 1), ternary("abc", 0), ternary("abc"), ternary("bc", 1));
  const s = "sort me"; out.push([...s].sort().join(""), s.split("").sort((a, b) => a < b ? 1 : a > b ? -1 : 0).join(""), s.split("").filter((c) => c !== "o").join(""), new Set(s).size);
  const sum = { n: 0 }; for (const c of "3141") sum.n += +c; out.push(sum.n); const o = { a: 1, b: 2 }; for (const c of "abc") out.push(o[c]);
  const f = ((c) => () => c)("q"[0]); out.push(f(), f() === "q"); let last = ""; for (const c of "xyz") { if (c > last) last = c; } out.push(last, last.length);
  const tagged = "x"[0] === "x" ? { k: "k"[0] } : null; out.push(JSON.stringify(tagged), tagged.k === "k", tagged.k + 1, "b"[0] + "c"[0] === "bc", "9"[0] * 2, "9"[0] == 9, "a"[0] instanceof Object, Object("a"[0]).length);
  return out.join(";");
}`;

/** The order of characters, null and undefined, also against texts that count as numbers. */
const ORDERS = `
class Maybe { constructor(v) { this.v = v; } }
function against(m) {
  const v = m.v;
  return [v < "a", v <= "a", v > "a", v >= "a", "a" < v, "a" <= v, "a" > v, "a" >= v, v < "0", v <= "0", v > "0", v >= "0", "0" < v, "0" <= v, "0" > v, "0" >= v,
    v < "5", v <= "5", v > "5", v >= "5", "5" < v, "5" <= v, "5" > v, "5" >= v, v < "", v <= "", v > "", v >= "", "" < v, "" <= v, "" > v, "" >= v,
    v < " ", v >= " ", " " <= v, v < "ab", v >= "ab", "ab" < v, v < "10", "10" > v, v <= "-1", v >= "-1", v < "\\uffff", v >= "\\uffff", v < "\\u00a0", v >= "\\u00a0"].map(Number).join("");
}
function onlyNull(m) { return [m.v < "a", m.v <= "5", m.v >= "0", m.v > "", "9" >= m.v, "0" > m.v, m.v < m.v, m.v <= m.v].map(Number).join(""); }
function two(a, b) { return [a.v < b.v, a.v <= b.v, a.v > b.v, a.v >= b.v].map(Number).join(""); }
class Null { constructor(v) { this.v = v; } }
function main(texts, more) {
  const out = []; const all = [null, undefined].map((v) => new Maybe(v)); const nulls = [new Null(null)];
  for (const t of texts) for (let i = 0; i < t.length; i++) { all.push(new Maybe(t[i])); nulls.push(new Null(t.charAt(i))); }
  nulls.push(new Null("")); all.push(new Maybe(""));
  for (const m of all) out.push(against(m)); for (const m of nulls) out.push(onlyNull(m));
  for (const a of all) for (const b of all) out.push(two(a, b)); for (const a of nulls) for (const b of nulls) out.push(two(a, b));
  for (const m of all) out.push(m.v < more ? 1 : 0, m.v >= more ? 1 : 0, more > m.v ? 1 : 0, m.v === more, more == m.v);
  return out.join();
}
function test() { return [main(["a05\\u00a0 \\uffff\\u0000", "-1z"], "ab"), main(["b"], "b"), main(["b"], ""), main(["b"], "0")].join("\\n"); }`;

/** The program changes what reading a unit gives. */
const REPLACED = `
Object.defineProperty(String.prototype, "3", { get() { return this.length > 3 ? "never" : "proto" + this.length; }, configurable: true });
String.prototype[5] = 55;
class Cell { constructor(v) { this.v = v; } }
function read(s, i) { return new Cell(s[i]); }
function test() {
const out = [];
for (const s of ["", "ab", "abcd"]) for (let i = 0; i < 7; i++) { const c = read(s, i); out.push(String(c.v), c.v === "proto2", c.v === 55, c.v === undefined, typeof c.v); }
const old = String.prototype.charAt;
String.prototype.charAt = function (i) { return i === 1 ? "two" : old.call(this, i) + "!"; };
function second(s, i) { return new Cell(s.charAt(i)); }
for (let i = 0; i < 3; i++) { const c = second("abc", i); out.push(c.v, c.v === "two", c.v === "a!", c.v.length); }
String.prototype.charAt = old;
for (let i = 0; i < 3; i++) { const c = second("abc", i); out.push(c.v, c.v === "a"); }
String.prototype.slice = () => null;
out.push(String("abc".slice(0, 1)));
return out.join();
}`;

/** Calls that are spelled as if they cut one unit, and cut more or do more. */
const SPELLED = `
class Cell { constructor(v) { this.v = v; } }
class Scanner { constructor(t) { this.t = t; this.at = 0; this.c = ""; } read() { this.c = this.t.substring(this.at, this.at + 1); return this.c; } }
const calls = Function.prototype.call, slice = String.prototype.slice;
const BOUND = { slice: slice.bind("abcdef", 1) }, WHOLE = { slice: slice.bind("abcdef") }, CALLED = { slice: calls.bind(slice) };
function cut(t, n) { return new Cell(t.slice(n, n + 1)); }
function power(base, by) { const at = base ** by; return new Cell("abcdef".slice(at, at + 1)); }
function powerOf(base, by) { const at = Math.pow(base, by) - 2 ** -53; return new Cell("abcdef".substring(at, at + 1)); }
function told(c) { return [c.v, c.v.length, c.v == null, c.v ? "t" : "f", c.v === "b"].join(" "); }
function test() {
  const out = []; let log = ""; const note = (x) => { log += x; return 1; }; const missing = () => { throw new RangeError("x"); };
  const s = new Scanner("abcdef");
  for (const at of [1 - 2 ** -53, 1.9999999999999998, 3.9999999999999996, 0.5, 2, -1]) { s.at = at; out.push(s.read(), s.c.length); }
  for (const n of [3, 4, -12]) for (const t of [BOUND, WHOLE, CALLED]) out.push(told(cut(t, n)));
  for (const by of [0, 1, -1, 2]) out.push(told(power(2, by)), told(powerOf(2, by)));
  out.push(told(new Cell("abc".charAt(0, note("one")))), told(new Cell("abc".substring(1, 1 + 1, note("two")))), told(new Cell("abc".substr(1, 1, note("three")))), log);
  try { out.push(new Cell("abc".charAt(0, missing()))); } catch (e) { out.push(e.name); }
  let k = 0; out.push(told(new Cell("abc".charAt(k, k++))), k);
  const named = { get a() { return 1; } }; out.push(Object.getOwnPropertyDescriptor(named, "a").get.name === "get a");
  return out.join();
}`;

/** Places that are no plain numbers, and receivers that are no texts. */
const PLACES = `
class Box { constructor(v) { this.v = v; } }
let n = 0;
const place = { valueOf() { n++; return n; } };
const arr = ["ab", "c", "d"];
function el(a, i) { return new Box(a[i]); }
function sl(a, i) { return new Box(a.slice(i, i + 1)); }
function m(a, i) { return new Box(a.at(i)); }
function test() {
const out = [];
for (const a of [arr, "xyz"]) for (const i of [0, 1, "1", "01", -1, true]) { const e = el(a, i), s = sl(a, i), q = m(a, i); out.push(String(e.v), e.v === "c", e.v === "y", String(s.v), s.v === "y", s.v == "c", String(q.v), q.v === "d"); }
out.push("abcdef".charAt(place), "abcdef".substring(place, 3), "abcdef".slice(place, n + 1), n);
let i = 0; const s = "abcdef";
out.push(s.slice(i++, i), s.slice(i++, i), s.substring(i, ++i), s.substring(i, i + 1), s.substr(i, i), s.substr(1, 1), s.substr(0), s.slice(i - 1, i), s.slice(-1), s.slice(-2, -1), s.slice(-1, 1), s.substring(1, 0), s.substring(-1, 1), s.slice(1, undefined), s.substring(5), s.substring(NaN, 1));
let j = 0.5; const half = new Box(s.substring(j, j + 1)), halfs = new Box(s.slice(-0.5, 0.5)), big = new Box(s.slice(2 ** 53, 2 ** 53 + 1)); out.push(half.v, halfs.v, big.v, half.v === "a", half.v === "ab", halfs.v === "");
let k = 1.5; const more = new Box(s.substring(k, k + 1)); out.push(more.v, more.v === "b", more.v.length);
const neg = -1; const wide = new Box(s.slice(neg, neg + 1)), wide2 = new Box(s.substring(neg, neg + 1)); out.push(wide.v === "", wide2.v === "", s.slice(-3, -3 + 1), s.slice(-1, -1 + 1));
let reads = 0; const moving = { text: "abcdef", get at() { return reads++; } };
const moved = new Box(moving.text.substring(moving.at, moving.at + 1)), fixed = new Box(moving.text.substring(moving.at, moving.at + 1)); out.push(moved.v, moved.v.length, fixed.v === "c", reads);
return out.join();
}`;

/** What compares texts, makes them or boxes values. */
const SLOW = ["strict_eq", "string_compare", "__str_", "text-of-unit", "substring", "$__extern_is_undefined"];

describe("#10985 characters as numbers", TIMEOUT, () => {
  it("compares no text in the methods of a parser", async () => {
    const { binary, wat } = await compiled(PARSER, "real", { emitWat: true });
    expect(await answerIn(binary)).toBe(engineAnswerOf(PARSER));
    for (const method of ["read", "accept", "isDigit", "isLetter", "kind"]) {
      const text = callsIn(wat, `Scanner_${method}__of_call_0`);
      expect(text, method).not.toBe("");
      for (const helper of SLOW) expect(text, method).not.toContain(helper);
    }
  });

  it.each([
    ["uses", USES, ["Cell", "Maybe"]],
    ["moves", MOVES, ["Reader"]],
    ["orders", ORDERS, ["Maybe", "Null"]],
    ["replaced reads", REPLACED, []],
    ["misleading calls", SPELLED, []],
    ["unusual places", PLACES, []],
  ])("gives for %s what V8 gives", async (_, source, withCharacters) => {
    const expected = engineAnswerOf(source);
    const { binary, wat } = await compiled(source, "real", { emitWat: true });
    expect(await answerIn(binary)).toBe(expected);
    for (const name of withCharacters)
      expect(wat).toMatch(new RegExp(`\\(type \\$${name} .*\\(field \\$\\.[vc] \\(mut i32\\)\\)`));
    expect((await run(source, "real", { target: "linear" })).answer).toBe(expected);
  });
});
