// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#8646) The dispatcher of a call through a dynamic value has one arm per closure signature, whatever the closures of
// that signature capture.
import { afterEach, expect, it, vi } from "vitest";

import { compile } from "../src/test262/test262-prepared-entry.js";
import { agreesWithNode } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const CALLS = "var fs = { f: one, g: two }; var out = ''; for (var k in fs) out += fs[k](1);";

/** The closure calls in the body of the one-argument dispatcher, one per arm; its one caller may hold that body. */
async function arms(source: string): Promise<number> {
  const result = await compile(source, {
    fileName: "test.js",
    allowJs: true,
    target: "standalone",
    wholeProgram: { kind: "prepared-program-required", version: 1 },
    scriptGoal: true,
    skipSemanticDiagnostics: true,
    sourceMap: false,
    emitWat: true,
    // Else the top-level code runs while compiling, and the module has nothing left of it (#9059).
    deferTopLevelInit: true,
  });
  if (!result.success) throw new Error(result.errors.map((error) => error.message).join("; "));
  const dispatcher = result.wat.indexOf("(func $__call_fn_method_1");
  const start = dispatcher > 0 ? dispatcher : result.wat.indexOf("(func $<module-init>");
  expect(start).toBeGreaterThan(0);
  return result.wat.slice(start, result.wat.indexOf("\n  (func", start + 1)).split("call_ref").length - 1;
}

it("has one arm per signature, whatever the closures capture", async () => {
  const plain = "function one(x) { return x; } function two(x) { return 'b' + x; }";
  const capturing = `function a(p) { return function (x) { return p + x; }; }
    function b(p, q) { return function (x) { return p + q + x; }; } var one = a('a'), two = b('b', 'c');`;
  const twoArities = capturing.replace(
    "return function (x) { return p + q + x; }",
    "return function () { return p + q; }",
  );
  expect(await arms(`${plain} ${CALLS}`)).toBe(1);
  expect(await arms(`${capturing} ${CALLS}`)).toBe(1);
  expect(await arms(`${twoArities} ${CALLS}`)).toBe(2);
});

// The two below hold without #8646 too: they guard what an arm must keep apart.
it("calls each closure with its own captures, receiver and argument count", () =>
  agreesWithNode(`
    function num(a) { return function (x) { return a; }; }
    function bool(a) { return function (x) { return a > 1; }; }
    function none(a) { return function (x) { a = x; }; }
    function self(a) { return function (x, y) { return String(this.z) + a + x + y + arguments.length; }; }
    var o = { z: 3, a: num(5), b: bool(5), c: none(5), d: self(1) };
    var out = "";
    for (var k in o) if (k !== "z") out += typeof o[k](2) + String(o[k](2)) + ";";`));

it("calls a built-in next to a source closure of the same length", () =>
  agreesWithNode(`
    var h = {}, got = [];
    new Promise(function (resolve) { h.r = resolve; });
    function keep(list) { return function (v) { list.push(v); }; }
    h.s = keep(got);
    var out = "";
    for (var k in h) out += String(h[k](4));
    out += got.length;`));
