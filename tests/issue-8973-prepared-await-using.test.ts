// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8973) `await using` on the Prepared path: what a scope disposes, in which order and in which job, compared with node 25.
import { afterEach, describe, expect, it } from "vitest";
import { refusal, runnerOptions, yieldToRpc } from "./helpers/prepared-node-agreement.js";
import { TICKS, printsAsNode } from "./helpers/prepared-print-agreement.js";

afterEach(yieldToRpc);

const SLOW = 300_000;
/** Resources that print when they are disposed of: `asyncly` awaits one job itself, `sync` has only `@@dispose`. */
const RESOURCES = `${TICKS}
var at = function (what) { print(what + " @" + tick); };
var asyncly = function (name, error) {
  return { async [Symbol.asyncDispose]() { at(name + " starts"); await 0; at(name + " ends"); if (error) throw error; } };
};
var sync = function (name, error) {
  return { [Symbol.dispose]() { at(name); if (error) throw error; return { then() { at("never"); } }; } };
};
`;
const agrees = (body: string) => printsAsNode(RESOURCES + body);

describe("#8973 await using on the Prepared path", { timeout: SLOW }, () => {
  it("disposes a block's resources in reverse and awaits each", () =>
    agrees(`
ticks(24);
on("block", (async function () {
  { await using a = asyncly("a"), b = sync("b"); using c = sync("c"); await using none = null; at("body"); }
  at("after");
  { await using none = undefined; at("nothing to dispose"); }
  at("one job later");
  { using c = sync("c alone"); await using none = null; using d = sync("d"); }
  at("one job for both");
})());
`));

  it("disposes at every way out of a scope", () =>
    agrees(`
ticks(60);
var leaves = async function (how) {
  for (var i = 0; i < 3; i++) {
    await using r = asyncly(how + i);
    if (how === "return") return "returned";
    if (how === "break") break;
    if (how === "continue") continue;
    if (how === "throw") throw "thrown";
    at("end of " + i);
  }
  return "left";
};
on("all", (async function () {
  for (const how of ["return", "break", "continue", "throw", "x"])
    try { at(await leaves(how)); } catch (e) { at("caught " + e); }
})());
`));

  it("chains the errors of the body and the disposals", () =>
    agrees(`
ticks(40);
var shown = function (e) {
  return e instanceof SuppressedError ? "[" + shown(e.error) + " over " + shown(e.suppressed) + "]" : e.name || e;
};
var fails = async function (run) { try { await run(); at("no error"); } catch (e) { at(shown(e)); } };
(async function () {
  await fails(async function () { await using a = asyncly("a", "A"); });
  await fails(async function () { await using a = sync("s", "S"); });
  await fails(async function () { await using a = asyncly("a", "A"), b = sync("b", "B"); using c = sync("c", "C"); throw "body"; });
  await fails(async function () { await using a = asyncly("a"); await using b = 1; });
  await fails(async function () { await using a = asyncly("a"), b = {}; });
  await fails(async function () { await using a = { [Symbol.asyncDispose]: 1 }; });
})().catch(function (e) { at("lost " + e); });
`));

  it("reads the methods once, and @@dispose only where @@asyncDispose is undefined or null", () =>
    agrees(`
ticks(30);
var reads = function (name, first, second) {
  return {
    get [Symbol.asyncDispose]() { at(name + " reads asyncDispose"); return first; },
    get [Symbol.dispose]() { at(name + " reads dispose"); return second; },
  };
};
var method = function () { at("called with " + arguments.length + (this.tag === undefined)); return { then(f) { at("then"); f(); } }; };
on("done", (async function () {
  { await using a = reads("a", method, method); at("body a"); }
  { await using b = reads("b", undefined, method); at("body b"); }
  { await using c = reads("c", null, method); at("body c"); }
  at("end");
})());
`));

  it("disposes for a loop head, once per step or once at the end", () =>
    agrees(`
ticks(60);
on("loops", (async function () {
  for (await using r = asyncly("head"), i = null; ; ) { at("body"); break; }
  for (await using r of [asyncly("x"), null, sync("y")]) at("step " + (r === null));
  for await (await using r of [asyncly("z")]) at("awaited step");
  at("end");
})());
`));

  it("disposes in arrows, methods and async generators", () =>
    agrees(`
ticks(60);
var arrow = async () => { await using r = asyncly("arrow"); return 1; };
class C { async m() { await using r = sync("method"); return 2; } }
var gen = async function* () { await using r = asyncly("gen"); yield 1; yield 2; };
on("all", (async function () {
  at(await arrow()); at(await new C().m());
  for await (const v of gen()) { at("got " + v); break; }
  for await (const v of gen()) at("got " + v);
  at("end");
})());
`));

  it("refuses one where nothing awaits", async () => {
    const sources = [
      "function* g() { { await using a = null; } yield 1; } g();",
      "function f() { await using a = null; } f();",
      "function f() { return function () { await using a = null; }; } f();",
    ];
    for (const source of sources) expect(await refusal(source, runnerOptions()), source).toContain("'await using'");
  });
});
