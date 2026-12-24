// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #8948: the instances of a sealed constructor are structs with typed fields. Each program runs with the
 * analysis, without it, and in the JS engine; the three answers are the same.
 */
import { createContext, runInContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";
import type * as Analysis from "../src/ir/analysis/object-flow/sealed-objects.js";
import { NO_SEALED_LAYOUTS } from "../src/ir/program/sealed-layouts.js";
import { ts } from "../src/ts-api.js";
import { compile } from "../src/test262/test262-prepared-entry.js";

const analysis = vi.hoisted(() => ({ runs: true, sealed: [] as string[] }));
vi.mock("../src/ir/analysis/object-flow/sealed-objects.js", async (original) => {
  const actual = await original<typeof Analysis>();
  const sealedLayoutsOf: typeof Analysis.sealedLayoutsOf = (sources, checker, identity) => {
    if (!analysis.runs) return NO_SEALED_LAYOUTS;
    const layouts = actual.sealedLayoutsOf(sources, checker, identity);
    const names = new Map(
      [...identity.unitIdByDeclaration].map(([node, id]) => [
        String(id),
        ts.getNameOfDeclaration(node as ts.Declaration)?.getText(),
      ]),
    );
    analysis.sealed = [...layouts.constructors]
      .filter(([, verdict]) => verdict.kind === "sealed")
      .map(([id]) => names.get(String(id)) ?? String(id));
    return layouts;
  };
  return { ...actual, sealedLayoutsOf };
});

const OPTIONS = {
  fileName: "sealed.ts",
  allowJs: true,
  skipSemanticDiagnostics: true,
  target: "standalone",
  wholeProgram: { kind: "prepared-program-required", version: 1 },
} as const;

/** The program's `test()` gives a string; the module answers it one unit at a time. */
const READER = `
var __text;
export function unit(i: number): number { if (i === 0) __text = String(test()); return i < __text.length ? __text.charCodeAt(i) : -1; }`;

async function run(source: string): Promise<{ answer: string; binary: Uint8Array }> {
  const result = await compile(source + READER, { ...OPTIONS } as never);
  expect(result.success, result.success ? "" : JSON.stringify(result.errors)).toBe(true);
  const { exports } = (await WebAssembly.instantiate(result.binary as BufferSource, {})).instance;
  const unit = exports.unit as (i: number) => number;
  let answer = "";
  for (let i = 0, code = unit(0); code >= 0; code = unit(++i)) answer += String.fromCharCode(code);
  return { answer, binary: result.binary };
}

/** The program answers as in the JS engine, with the instances of `sealed` as structs and with none. */
async function check(source: string, sealed: readonly string[]) {
  analysis.sealed = [];
  const expected = String(runInContext(`${source}\ntest()`, createContext({})));
  analysis.runs = false;
  const generic = await run(source);
  analysis.runs = true;
  const typed = await run(source);
  expect(analysis.sealed).toEqual(sealed);
  expect(generic.answer).toBe(expected);
  expect(typed.answer).toBe(expected);
  expect(Buffer.compare(typed.binary, generic.binary) === 0).toBe(sealed.length === 0);
}

const POINT = `
function P(x, y) { this.x = x; this.y = y; }
P.prototype.add = function (o) { return new P(this.x + o.x, this.y + o.y); };
P.prototype.who = function () { return "P"; };
`;
const TWIN = `
function Q(x, y) { this.x = x; this.y = y; }
Q.prototype.who = function () { return "Q"; };
`;
const LIST = `
function L(next, v) { this.next = next; this.v = v; this.ok = v > 2; this.s = "s" + v; this.u = undefined; }
L.prototype.len = function () { return this.next === null ? 1 : 1 + this.next.len(); };
`;
const REPORT = `
var out = [];
function t(f) { try { out.push(String(f())); } catch (e) { out.push(e instanceof TypeError ? "TypeError" : "other"); } }
function id(v) { return v; }
`;

describe("#8948 instances of sealed constructors", { timeout: 120_000 }, () => {
  it("adds points in a loop", async () => {
    await check(
      `${POINT} function test() { var a = new P(0, 1), b = new P(1, 2.5);
        for (var i = 0; i < 1000; i++) a = a.add(b); return a.x * 3 + a.y; }`,
      ["P"],
    );
  });

  it("tells twins of equal fields apart, and answers as an object where it is used as a value", async () => {
    await check(
      `${POINT}${TWIN}${REPORT} function test() { var p = new P(1, 2), q = new Q(3, 4);
        t(function () { return p.who() + q.who(); });
        t(function () { return [p instanceof P, p instanceof Q, p instanceof Object, id(p) instanceof Array]; });
        t(function () { return typeof p + (p ? 1 : 2) + !p; });
        t(function () { return [p === p, p === q, p == q, p == null, id(p) == id(p), p !== undefined]; });
        t(function () { return [p, q, p].indexOf(q); });
        t(function () { return p.nothing; });
        t(function () { return p instanceof [3][0]; });
        return out.join(" "); }`,
      ["P", "Q"],
    );
  });

  it("updates number fields", async () => {
    await check(
      `${POINT}${REPORT} function test() { var p = new P(1, 2);
        t(function () { p.x += 5; return p.x; });
        t(function () { return p.x++ + ++p.x; });
        t(function () { p.x -= 0.5; return p.x * 2; });
        t(function () { return (p.x = 9) + p.x; });
        t(function () { var n = p.x; n = "now " + n; return n; });
        t(function () { p.x = -0; return 1 / p.x; });
        t(function () { p.x = NaN; return p.x === p.x; });
        return out.join(" "); }`,
      ["P"],
    );
  });

  it("keeps references, Booleans, strings and values of any kind, and throws on null", async () => {
    await check(
      `${POINT}${LIST}${REPORT} function test() { var l = new L(new L(null, 1), "z"), p = new P(1, 2);
        t(function () { return l.len(); });
        t(function () { return l.next.next === null; });
        t(function () { return l.next.next.v === 1; });
        t(function () { return l.u === undefined; });
        t(function () { l.u = l; return l.u === l && l.u.v === "z"; });
        t(function () { return [l.ok, l.next.ok, l.s, l.next.s]; });
        t(function () { l.v = p; return l.v.x; });
        t(function () { l.next = null; return l.len(); });
        t(function () { l.next.v = 1; });
        t(function () { return id(null).who(); });
        return out.join(" "); }`,
      ["P", "L"],
    );
  });

  it("takes the generic way for other receivers at the same site", async () => {
    await check(
      `${POINT}${REPORT} function get(o) { return o.x; } function set(o, v) { o.x = v; } function name(o) { return o.who(); }
      function test() { var p = new P(1, 2), o = { x: "plain", who: function () { return "object"; } };
        t(function () { return get(p) + get(o); });
        t(function () { set(p, 7); set(o, "changed"); return get(p) + get(o); });
        t(function () { return name(p) + name(o); });
        t(function () { return get(undefined); });
        return out.join(" "); }`,
      ["P"],
    );
  });

  it("leaves an object alone that a use takes as a whole", async () => {
    await check(
      `${POINT}${REPORT} function test() { var p = new P(1, 2);
        t(function () { return Object.keys(p).length; });
        t(function () { return p[id("x")]; });
        t(function () { return JSON.stringify(p); });
        return out.join(" "); }`,
      [],
    );
  });

  it("reads a key that is a field of some receivers and a method or nothing for others", async () => {
    await check(
      `${POINT}${REPORT} function A(v) { this.v = v; } function B(n) { this.n = n; }
      B.prototype.v = "from B";
      function test() { var list = [new A(4), new B(5), new P(1, 2)];
        t(function () { return [list[0].v, list[1].v, list[2].v, list[1].n, list[2].x]; });
        t(function () { return list[7].v; });
        return out.join(" "); }`,
      ["P", "A", "B"],
    );
  });

  it.each([
    ["new.target", "function N(x) { this.x = x; this.own = new.target === N; }", "new N(1).own"],
    [
      "Symbol.hasInstance",
      `function N(x) { this.x = x; } Object.defineProperty(N, Symbol.hasInstance, { value: function (v) { return v.x === 2; } });`,
      "[new N(1) instanceof N, new N(2) instanceof N]",
    ],
    ["getPrototypeOf", "function N(x) { this.x = x; }", "Object.getPrototypeOf(new N(1)) === N.prototype"],
  ])("makes no structs in a program that uses %s", async (_, declaration, value) => {
    await check(`${declaration} function test() { var n = new N(3); return n.x + " " + ${value}; }`, []);
  });
});
