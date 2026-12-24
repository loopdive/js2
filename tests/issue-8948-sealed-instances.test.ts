// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #8948: the instances of a sealed constructor are structs with typed fields. Each program runs with the facts written
 * by hand, without them, and in the JS engine; the three answers are the same.
 */
import { createContext, runInContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";
import type * as Program from "../src/ir/classes/sealed-program.js";
import type { SealedLayouts } from "../src/ir/program/sealed-layouts.js";
import { compile } from "../src/test262/test262-prepared-entry.js";
import { layoutsByHand, type LayoutsByHand } from "./helpers/sealed-layouts-by-hand.js";

type Identity = Parameters<typeof layoutsByHand>[1];
const facts = vi.hoisted(() => ({ of: undefined as ((identity: Identity) => SealedLayouts) | undefined }));
vi.mock("../src/ir/classes/sealed-program.js", async (original) => {
  const actual = await original<typeof Program>();
  // The program passes its whole planning context, of which the parameter's type shows a part.
  const prepareSealedProgram: typeof Program.prepareSealedProgram = (layouts, identity, storage) =>
    actual.prepareSealedProgram(facts.of?.(identity as unknown as Identity) ?? layouts, identity, storage);
  return { ...actual, prepareSealedProgram };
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

async function check(source: string, spec: LayoutsByHand, reached?: Parameters<typeof layoutsByHand>[2]) {
  const expected = String(runInContext(`${source}\ntest()`, createContext({})));
  facts.of = undefined;
  const generic = await run(source);
  facts.of = (identity) => layoutsByHand(spec, identity, reached);
  const sealed = await run(source);
  expect(generic.answer).toBe(expected);
  expect(sealed.answer).toBe(expected);
  expect(Buffer.compare(sealed.binary, generic.binary)).not.toBe(0);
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
const NUMBERS = { x: "f64", y: "f64" };

describe("#8948 instances of sealed constructors", { timeout: 120_000 }, () => {
  it("adds points in a loop", async () => {
    await check(
      `${POINT} function test() { var a = new P(0, 1), b = new P(1, 2.5);
        for (var i = 0; i < 1000; i++) a = a.add(b); return a.x * 3 + a.y; }`,
      { P: { fields: NUMBERS, methods: ["add", "who"] } },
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
        t(function () { return p instanceof id(3); });
        return out.join(" "); }`,
      {
        P: { fields: NUMBERS, methods: ["add", "who"], others: ["nothing"] },
        Q: { fields: NUMBERS, methods: ["who"], others: ["nothing"] },
      },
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
      { P: { fields: NUMBERS, methods: ["add", "who"] } },
    );
  });

  it("keeps references, Booleans, strings and values of any kind, and throws on null", async () => {
    await check(
      `${POINT}${LIST}${REPORT} function test() { var l = new L(new L(null, 1), "z"), p = new P(1, 2);
        t(function () { return l.len(); });
        t(function () { return l.next.next === null; });
        t(function () { return l.next.next.v; });
        t(function () { return l.u === undefined; });
        t(function () { l.u = l; return l.u === l && l.u.v; });
        t(function () { return [l.ok, l.next.ok, l.s, l.next.s]; });
        t(function () { l.v = p; return l.v.x; });
        t(function () { l.next = null; return l.len(); });
        t(function () { l.next.v = 1; });
        t(function () { return id(null).who(); });
        return out.join(" "); }`,
      {
        P: { fields: NUMBERS, methods: ["add", "who"] },
        L: { fields: { next: "L?", v: "dynamic", ok: "boolean", s: "string", u: "L!" }, methods: ["len"] },
      },
      { nullish: ["next", "v", "who"] },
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
      { P: { fields: NUMBERS, methods: ["add", "who"] } },
      { mixed: ["x", "who"], nullish: ["x"] },
    );
  });
});
