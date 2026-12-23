// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8579 — which built-ins and prototypes the Temporal library touches at run time, in node. Handed over from the review of
// PR 8647 as a working trial, to be turned into a test.
//
//   node scripts/trace-temporal-library.mjs <linked library.js> [programs.json]
//
// The library is linkedTemporalLibrary() of tests/helpers/temporal-library.ts. programs.json maps a name to a program that uses
// `Temporal`; without it, CALLS runs: every public member with many arguments. Each line of the output is a line of the
// library with what it touched directly. Expected on a clean library: reads of the caller's own objects, ToPrimitive, and the
// globals RangeError and TypeError.
import { readFileSync } from "node:fs";
import { Script, createContext, runInContext } from "node:vm";

const SETUP = String.raw`
var LOG = [];
function hostile(name, props) { // logs every trap
  return new Proxy(props, {
    get(t, k, r) { LOG.push(name + ".get " + String(k)); return t[k]; },
    has(t, k) { LOG.push(name + ".has " + String(k)); return k in t; },
    ownKeys(t) { LOG.push(name + ".ownKeys"); return Reflect.ownKeys(t); },
    getOwnPropertyDescriptor(t, k) { LOG.push(name + ".gopd " + String(k)); return Reflect.getOwnPropertyDescriptor(t, k); },
    getPrototypeOf(t) { LOG.push(name + ".getProto"); return Reflect.getPrototypeOf(t); },
    set(t, k, v) { LOG.push(name + ".set " + String(k)); t[k] = v; return true; } });
}
function num(name, v) { return { get [Symbol.toPrimitive]() { LOG.push(name + ".toPrim"); return undefined; }, get valueOf() { LOG.push(name + ".getValueOf"); return function () { LOG.push(name + ".valueOf"); return v; }; }, get toString() { LOG.push(name + ".getToString"); return function () { LOG.push(name + ".toString"); return String(v); }; } }; }
function show(v) { try { if (v === null || typeof v !== "object") return typeof v + ":" + String(v) + (Object.is(v, -0) ? "(-0)" : ""); return Object.prototype.toString.call(v) + String(v.toString()) + "|" + Object.getOwnPropertyNames(v); } catch (e) { return "show " + e; } }
function run(label, f) { LOG = []; var r; try { r = show(f()); } catch (e) { r = "THROW " + (e && e.constructor && e.constructor.name) + ": " + (e && e.message) + (e instanceof Error ? "" : "!"); } OUT.push([label, r, LOG.join(";")]); }
`;

const CALLS = String.raw`
var T = Temporal, names = ["Duration","Instant","PlainDate","PlainDateTime","PlainMonthDay","PlainTime","PlainYearMonth","ZonedDateTime"];
var mk = { Duration: () => [new T.Duration(1,2,3,4,5,6,7,8,9,10), T.Duration.from("-P1DT2H"), new T.Duration()], Instant: () => [new T.Instant(1234567890123456789n), new T.Instant(-1n)],
 PlainDate: () => [new T.PlainDate(2024,2,29), new T.PlainDate(-271821,4,19), new T.PlainDate(2020,1,1,"gregory")], PlainDateTime: () => [new T.PlainDateTime(2024,2,29,12,30,15,1,2,3), new T.PlainDateTime(2020,1,1,0,0,0,0,0,0,"gregory")],
 PlainMonthDay: () => [new T.PlainMonthDay(2,29), new T.PlainMonthDay(12,25)], PlainTime: () => [new T.PlainTime(23,59,59,999,999,999), new T.PlainTime()],
 PlainYearMonth: () => [new T.PlainYearMonth(2024,2), new T.PlainYearMonth(2019,12)], ZonedDateTime: () => [new T.ZonedDateTime(1709164800123456789n,"UTC"), new T.ZonedDateTime(-1n,"+05:30")] };
function bag(n, o) { return hostile(n, o); }
function args() { return [
 ["undef", () => undefined], ["null", () => null], ["true", () => true], ["5", () => 5], ["-0", () => -0], ["1.5", () => 1.5], ["NaN", () => NaN], ["Inf", () => Infinity], ["7n", () => 7n], ["sym", () => Symbol("q")], ["fn", () => function () {}], ["{}", () => ({})], ["[]", () => []], ["arr", () => ["hour"]], ["str", () => ""], ["str1", () => "s"], ["strx", () => "xyz"],
 ["hour", () => "hour"], ["days", () => "days"], ["day", () => "day"], ["months", () => "months"], ["Kelvin", () => "wee\u212A"], ["iso", () => "2024-02-29"], ["isoT", () => "2024-02-29T12:30:45.123456789+01:00[+01:00][u-ca=iso8601]"], ["isoZ", () => "2024-02-29T12:30:45Z"], ["isolow", () => "2024-02-29t12:30z[utc][U-CA=x]"], ["md", () => "--02-29"], ["md1", () => "-02-29"], ["md2", () => "02-29"], ["ym", () => "2024-02"], ["ymz", () => "-000000-02"], ["t", () => "T0930,5"], ["t2", () => "09:30:60"], ["P", () => "P1Y2M3W4DT5H6M7.000000008S"], ["p", () => "-pt1.5h"], ["P0", () => "P"], ["PT", () => "PT"], ["P,", () => "PT1,5M3S"], ["ann", () => "2024-02-29[!u-ca=iso8601][u-ca=gregory]"], ["ann2", () => "2024-02-29[foo=bar][u-ca=GREGORY]"], ["ann3", () => "2024-02-29["], ["ann4", () => "2024-02-29[="], ["tz", () => "UTC"], ["tzl", () => "etc/gmt"], ["tzK", () => "Et\u0131/utc"], ["off", () => "+0530"], ["offs", () => "+05:30:15"], ["minus", () => "\u22121"], ["cal", () => "GREGORY"], ["date", () => new Date(0)],
 ["full", () => bag("b", { year: 2023, month: 5, monthCode: "M05", day: 31, hour: 3, minute: 4, second: 5, millisecond: 6, microsecond: 7, nanosecond: 8, offset: "+00:00", timeZone: "UTC", calendar: "iso8601" })],
 ["part", () => bag("b", { year: 2023, month: 5, monthCode: "M05", day: 31, hour: 3, minute: 4, second: 5, millisecond: 6, microsecond: 7, nanosecond: 8, offset: "+00:00" })],
 ["nums", () => bag("b", { year: num("y", 2021), month: num("m", 13), day: num("d", 32), hour: num("h", 25), minute: num("mi", 61), overflow: num("o", "constrain") })],
 ["mc", () => bag("b", { monthCode: num("mc", "M02"), day: 30 })], ["mcL", () => bag("b", { year: 2020, monthCode: "M05L", day: 1 })], ["mc00", () => bag("b", { year: 2020, monthCode: "M00", day: 1 })], ["mcs", () => bag("b", { year: 2020, monthCode: "M1", day: 1 })], ["mcm", () => bag("b", { year: 2020, month: 3, monthCode: "M02", day: 1 })], ["mc13", () => bag("b", { year: 2020, monthCode: "M13", day: 1 })],
 ["month", () => bag("b", { month: 3 })], ["year", () => bag("b", { year: 2021 })], ["dayb", () => bag("b", { day: 31 })], ["neg", () => bag("b", { day: -1, month: 1 })], ["hr", () => bag("b", { hour: 30 })], ["offb", () => bag("b", { offset: "+01:00" })], ["offbad", () => bag("b", { offset: 5 })],
 ["dur", () => bag("b", { years: 1, months: num("mo", 2), weeks: 3, days: 4, hours: 5, minutes: 6, seconds: 7, milliseconds: 8, microseconds: 9, nanoseconds: 10 })], ["durt", () => bag("b", { hours: -5, nanoseconds: -1 })], ["mixed", () => bag("b", { hours: 5, minutes: -1 })], ["durf", () => bag("b", { hours: 5.5 })],
 ["opt", () => bag("o", { smallestUnit: "hours", largestUnit: "day", roundingIncrement: num("ri", 2), roundingMode: num("rm", "ceil"), overflow: "reject", offset: "use", disambiguation: "later", calendarName: "always", timeZoneName: "never", fractionalSecondDigits: 3, relativeTo: "2024-01-31", unit: "day", timeZone: "UTC", plainTime: "10:00", direction: "next" })],
 ["opt2", () => bag("o", { smallestUnit: "month", largestUnit: "auto", roundingMode: "halfEven", overflow: "constrain", offset: "prefer", fractionalSecondDigits: "auto", relativeTo: bag("rel", { year: 2024, month: 1, day: 31, timeZone: "UTC" }), unit: "months", calendarName: "critical" })],
 ["optbad", () => bag("o", { smallestUnit: "s", largestUnit: "s", roundingMode: "Ceil", overflow: "", fractionalSecondDigits: 10, unit: "eras" })], ["optu", () => bag("o", { smallestUnit: "microsecond", fractionalSecondDigits: 2.9 })], ["optm", () => bag("o", { smallestUnit: "minute" })], ["optsym", () => bag("o", { overflow: Symbol("x"), smallestUnit: Symbol("y") })],
 ["tpobj", () => ({ [Symbol.toPrimitive]: 5 })], ["tpret", () => ({ [Symbol.toPrimitive]() { return {}; } })], ["tptext", () => ({ [Symbol.toPrimitive](h) { LOG.push("hint " + h); return h === "number" ? 3 : "2020-05-05"; } })],
].concat(names.flatMap((n) => mk[n]().map((v, i) => [n + i, () => v]))); }
var A = args(), B = A.filter((a) => ["undef","opt","optbad"].includes(a[0]));
class_: for (const n of names) {
  const C = T[n]; const P = C.prototype;
  for (const k of Object.getOwnPropertyNames(C)) if (typeof C[k] === "function") for (const [a, f] of A) for (const [b, g] of B) run(n + "." + k + "(" + a + "," + b + ")", () => C[k](f(), g()));
  mk[n]().forEach((o, i) => { for (const k of Reflect.ownKeys(P)) { if (k === "constructor") continue; const d = Object.getOwnPropertyDescriptor(P, k); const s = n + i + "." + String(k);
    if (d.get) { run(s, () => o[k]); run(s + " bad", () => d.get.call({})); run(s + " prim", () => d.get.call(5)); }
    else if (typeof d.value === "function") { for (const [a, f] of A) for (const [b, g] of B) run(s + "(" + a + "," + b + ")", () => o[k](f(), g())); run(s + " bad", () => d.value.call({})); run(s + " undef", () => d.value.call(undefined)); } } });
  for (const [a, f] of A) { run("new " + n + "(" + a + ")", () => new C(f())); run("new " + n + "(1," + a + ")", () => new C(n === "Instant" || n === "ZonedDateTime" ? 1n : 1, f())); run("new " + n + "(1,1," + a + ")", () => new C(n === "ZonedDateTime" ? 1n : 1, n === "ZonedDateTime" ? "UTC" : 1, f())); run("new " + n + "(1,1,1," + a + ")", () => new C(1, 1, 1, f())); }
  run(n + "()", () => C()); // subclassing
  run("sub " + n, () => { class D extends C { constructor(...a) { LOG.push("D " + a.length); super(...a); } get extra() { return 1; } static get [Symbol.species]() { LOG.push("species"); return D; } } var x = n === "Instant" ? new D(5n) : n === "ZonedDateTime" ? new D(5n, "UTC") : new D(1, 1, 1, 0); var y = D.from(x); var z = x.with ? (function () { try { return x.with({ day: 2, hours: 1, hour: 2, month: 2 }); } catch (e) { return e; } })() : 0; return [x instanceof D, y instanceof D, y.constructor === C, z instanceof D, x.extra, Object.prototype.toString.call(x), String(x)].join(); });
  run("newTarget " + n, () => { var nt = function () {}.bind(); Object.defineProperty(nt, "prototype", { get() { LOG.push("proto"); return null; } }); var x = Reflect.construct(C, n === "Instant" ? [5n] : n === "ZonedDateTime" ? [5n, "UTC"] : [1, 1, 1], nt); return Object.getPrototypeOf(x) === P; });
  run("shape " + n, () => JSON.stringify(Reflect.ownKeys(P).concat(Reflect.ownKeys(C)).map((k) => { var d = Object.getOwnPropertyDescriptor(P, k) || Object.getOwnPropertyDescriptor(C, k); var f = d.get || d.value; return [String(k), d.enumerable, d.writable, d.configurable, typeof f === "function" ? [f.name, f.length] : ""]; })));
}
for (const k of Object.getOwnPropertyNames(T.Now)) if (typeof T.Now[k] === "function") for (const [a, f] of A) run("Now." + k + "(" + a + ")", () => { var r = T.Now[k](f()); return r.constructor ? r.constructor.name : r; });
run("Date", () => new Date(-1).toTemporalInstant()); run("DateInv", () => new Date(NaN).toTemporalInstant()); run("Date bad", () => Date.prototype.toTemporalInstant.call({}));
`;

/** Wraps the built-ins, and puts a watcher behind Array, String, Function and Object.prototype. */
const TRACER = String.raw`
(() => {
  const E = Error, cap = Error.captureStackTrace, gopd = Object.getOwnPropertyDescriptor, def = Object.defineProperty, ap = Reflect.apply, con = Reflect.construct, S = String, keys = Reflect.ownKeys, hits = HITS, RO = Object.prototype, get = Reflect.get;
  Error.stackTraceLimit = 2; let busy = false;
  E.prepareStackTrace = (e, s) => { const c = s[0]; return c ? c.getFileName() + ":" + c.getLineNumber() : ""; };
  function caller(f) { const o = {}; cap(o, f); return o.stack; }
  function note(what, f) { if (busy) return; busy = true; try { const c = caller(f); if (c && c[0] === "L" && c[1] === "I" && c[2] === "B") { const k = what + " @" + c; hits[k] = (hits[k] | 0) + 1; } } finally { busy = false; } }
  globalThis.PROTO = (nm) => new Proxy(RO, { get: function g(t, k, r) { note("missing read " + nm + "[" + S(k) + "]", g); return get(t, k, r); }, set: function s(t, k, v, r) { note("missing write " + nm + "[" + S(k) + "]", s); return def(r, k, { __proto__: null, value: v, writable: true, enumerable: true, configurable: true }), true; }, has: function h(t, k) { note("in " + nm + " " + S(k), h); return k in t; } });
  const owners = {}; for (const k of keys(globalThis)) { if (k === "Temporal" || k === "OUT" || k === "LOG" || k === "HITS" || k === "NAMES" || k==="PROTO" || k === "Error" || k==="globalThis") continue; const v = gopd(globalThis, k).value; if (v === globalThis) continue; if (typeof v === "function" && /native code/.test(Function.prototype.toString.call(v))) { owners[k] = v; if (v.prototype) owners[k + ".prototype"] = v.prototype; } else if (v && typeof v === "object" && /^(Math|Reflect|JSON|Intl|Atomics)$/.test(k)) owners[k] = v; }
  for (const n of Object.getOwnPropertyNames(Temporal)) { owners['T.' + n] = Temporal[n]; if (Temporal[n].prototype) owners['T.' + n + '.prototype'] = Temporal[n].prototype; } owners.ArrayIterator = Object.getPrototypeOf([][Symbol.iterator]()); owners.StringIterator = Object.getPrototypeOf(""[Symbol.iterator]());
  for (const o in owners) { const ob = owners[o]; for (const k of keys(ob)) { if (k === "constructor" || k === "prototype") continue; const d = gopd(ob, k); if (!d || !d.configurable) continue;
    if (typeof d.value === "function") { const orig = d.value; const w = { f(...a) { note("call " + o + "." + S(k), w); return new.target ? con(orig, a) : ap(orig, this, a); } }.f; const w2 = function (...a) { note("call " + o + "." + S(k), w2); return new.target ? con(orig, a) : ap(orig, this, a); }; def(ob, k, { ...d, value: w2 }); }
    else if (d.get) { const g0 = d.get; const g = function () { note("get " + o + "." + S(k), g); return ap(g0, this, []); }; def(ob, k, { ...d, get: g }); } } }
  // the globals themselves
  for (const k of ["Array","String","Number","BigInt","Date","Math","Object","Reflect","Symbol","WeakMap","Map","Set","RegExp","TypeError","RangeError","Error","Promise","Function","parseInt","isNaN","Intl","JSON"]) { let v = globalThis[k]; def(globalThis, k, { get: function g() { note("global " + k, g); return v; }, set(x) { v = x; }, configurable: true }); }
  Object.setPrototypeOf(Array.prototype, PROTO("Array")); Object.setPrototypeOf(String.prototype, PROTO("String")); Object.setPrototypeOf(Function.prototype, PROTO("Function"));
  for (const k of [...NAMES, ...Array.from({ length: 40 }, (_, i) => S(i)), "-1", "NaN", "undefined"]) { if (gopd(RO, k)) continue; const g = function () { note("missing read Object[" + k + "]", g); return undefined; }; const s = function (v) { note("missing write Object[" + k + "]", s); def(this, k, { __proto__: null, value: v, writable: true, enumerable: true, configurable: true }); }; def(RO, k, { get: g, set: s, configurable: true }); }
})();`;

const library = readFileSync(process.argv[2], "utf8");
const context = createContext({ HITS: Object.create(null) });
const expose =
  "Object.defineProperty(globalThis, 'Temporal', { value: Temporal, writable: true, configurable: true });";
new Script(`(() => { "use strict"; ${library}\n${expose} })()`, { filename: "LIB" }).runInContext(context);
runInContext(SETUP, context);
const DESCRIPTOR_KEYS = ["get", "set", "value", "writable", "configurable", "enumerable"];
context.NAMES = [...new Set(library.match(/[A-Za-z_$][\w$]*/g))].filter((name) => !DESCRIPTOR_KEYS.includes(name));
new Script(TRACER, { filename: "tracer" }).runInContext(context);
const programs = process.argv[3]
  ? Object.values(JSON.parse(readFileSync(process.argv[3], "utf8")))
  : [`var OUT = { push() {} };\n${CALLS}`];
for (const program of programs) runInContext(`(function () {${program}\n})()`, context);

const lines = library.split("\n");
const touched = new Map();
for (const hit of Object.keys(context.HITS).sort()) {
  const [, what, line] = /^(.*) @LIB:(\d+)$/.exec(hit);
  const place = `${lines[line - 1].trim()}  (line ${line})`;
  touched.set(place, [...(touched.get(place) ?? []), what]);
}
for (const [place, what] of touched) console.log(`${place}\n    ${what.join(", ")}`);
