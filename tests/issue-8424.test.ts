// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { compile } from "../src/test262/test262-prepared-entry.js";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

const agrees = (source: string) => agreesWithNode(source, true, runnerOptions(), freshRealmOut);

it("converts a RegExp wherever a text or a primitive is needed", async () => {
  await agrees(`
    var keyed = {}, own = /x/g;
    keyed[/a/i] = 1;
    own.toString = function () { return "own"; };
    var out = [String(/a/g), "" + /a\\/b/gimsuy, /q/y.toString(), String(RegExp.prototype), String(new RegExp("/")),
      Object.keys(keyed)[0], isNaN(+/a/), /a/ == "/a/", "x/a/y".indexOf(/a/), [/a/, /b/g].join("|"), own + ""].join();
  `);
}, 600000);

it("reads source, then flags, of any object and converts each", async () => {
  await agrees(`
    var log = "", toString = RegExp.prototype.toString;
    function text(name) { return { toString: function () { log += name; return name; } }; }
    var o = { get source() { log += "1"; return text("S"); }, get flags() { log += "2"; return text("F"); } };
    var out = [toString.call(o), log, toString.call({}), toString.call([]), toString.call({ source: null, flags: 3 })].join();
    var own = /a/g;
    Object.defineProperty(own, "flags", { value: "zz" });
    out += own + toString.length + toString.name;
  `);
}, 600000);

it("throws for a primitive receiver and lets a getter's error through", async () => {
  await agrees(`
    var toString = RegExp.prototype.toString, out = "";
    function t(f) { try { out += f(); } catch (e) { out += e.name; } }
    [undefined, null, true, "x", 1].forEach(function (v) { t(function () { return toString.call(v); }); });
    t(function () { return toString.call({ get source() { throw new RangeError("s"); } }); });
    t(function () { return toString.call({ source: "a", get flags() { throw new EvalError("f"); } }); });
    t(function () { return String(Object.create(/a/g)); });
  `);
}, 600000);

it("uses a replaced RegExp.prototype.toString, and the root's once it is deleted", async () => {
  await agrees(`
    RegExp.prototype.toString = function () { return "patched"; };
    var out = String(/b/) + /b/.toString();
    delete RegExp.prototype.toString;
    out += /b/;
  `);
}, 600000);

it("converts a RegExp in a module that runs no top-level code", async () => {
  // Written in place, the conversion of `source` contained itself, and the compiler threw a RangeError.
  const source = `export function test(): number {
    const own: any = /b/;
    own.toString = function () { return "own"; };
    return /b/.test("abc") && String(/b/g) === "/b/g" && own + "" === "own" ? 1 : 0;
  }`;
  const options = {
    wholeProgram: { kind: "prepared-program-required", version: 1 },
    target: "standalone",
    fileName: "module.ts",
    sourceMap: false,
    optimize: false,
    emitWat: false,
    skipSemanticDiagnostics: true,
  } as const;
  const { success, errors, binary } = await compile(source, options, undefined, "refuse");
  expect(success, errors.map(({ message }) => message).join()).toBe(true);
  const { exports } = new WebAssembly.Instance(new WebAssembly.Module(binary), {});
  expect((exports.test as () => number)()).toBe(1);
}, 600000);
