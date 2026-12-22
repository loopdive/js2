// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#8646) The dispatcher of a call through a dynamic value has one arm per closure signature, whatever the closures of
// that signature capture.
import { afterEach, expect, it, vi } from "vitest";

import { compile } from "../src/test262/test262-prepared-entry.js";
import { agreesWithNode } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const CALLS = "var fs = { f: one, g: two }; var out = ''; for (var k in fs) out += fs[k](1);";

/** The type tests in the body of the one-argument dispatcher. */
async function typeTests(source: string): Promise<number> {
  const result = await compile(source, {
    fileName: "test.js",
    allowJs: true,
    target: "standalone",
    wholeProgram: { kind: "prepared-program-required", version: 1 },
    scriptGoal: true,
    skipSemanticDiagnostics: true,
    sourceMap: false,
    emitWat: true,
  });
  if (!result.success) throw new Error(result.errors.map((error) => error.message).join("; "));
  const start = result.wat.indexOf("(func $__call_fn_method_1");
  expect(start).toBeGreaterThan(0);
  return result.wat.slice(start, result.wat.indexOf("\n  (func", start + 1)).split("ref.test").length - 1;
}

it("has as many arms for closures that capture as for closures that do not", async () => {
  const plain = "function one(x) { return x; } function two(x) { return 'b' + x; }";
  const capturing = `function a(p) { return function (x) { return p + x; }; }
    function b(p, q) { return function (x) { return p + q + x; }; } var one = a('a'), two = b('b', 'c');`;
  expect(await typeTests(`${capturing} ${CALLS}`)).toBe(await typeTests(`${plain} ${CALLS}`));
});

it("calls each closure with its own captures, receiver and result kind", () =>
  agreesWithNode(`
    function num(a) { return function (x) { return a; }; }
    function bool(a) { return function (x) { return a > 1; }; }
    function none(a) { return function (x) { a = x; }; }
    function self(a) { return function (x, y) { return String(this.z) + a + x + y + arguments.length; }; }
    var o = { z: 3, a: num(5), b: bool(5), c: none(5), d: self(1) };
    var out = "";
    for (var k in o) if (k !== "z") out += typeof o[k](2) + String(o[k](2)) + ";";`));

it("runs a Promise's own resolve function called through a value next to a closure of its signature", () =>
  agreesWithNode(`
    var h = {}, got = [];
    new Promise(function (resolve) { h.r = resolve; });
    function keep(list) { return function (v) { list.push(v); }; }
    h.s = keep(got);
    var out = "";
    for (var k in h) out += String(h[k](4));
    out += got.length;`));
