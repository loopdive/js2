// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { ts } from "../src/ts-api.js";
import { planAsciiSwitch } from "../src/ir/analysis/ascii-prefix-loop.js";
import { compileMulti, requiredPreparedEmission } from "../src/test262/test262-prepared-entry.js";

const subject =
  `
var Scanner = function(s) { this.text = s; this.index = 0; this.lines = 0; };
var methods = Scanner.prototype;
methods.move = function() {
  done: while (this.index < this.text.length) {
    var c = this.text.charCodeAt(this.index);
    switch (c) {
      case 32: case 95: ++this.index; break;
      case 10: ++this.lines; ++this.index; break;
      case 47: this.lines += 5; break done;
      default:
        if (c === 9 || c >= 128 && this.lines < 1) { ++this.index; }
        else { break done; }
    }
  }
  return this.index + this.lines * 100;
};
/** @param {number} n @returns {number} */
function witness(n) {
  var item = new Scanner("  _x"), observed = 0, pos = 0;
  if (n === 1) item.text = "  " + String.fromCharCode(10) + "_x";
  if (n === 2) item.text = " _/x";
  if (n === 3) item.text = "é  x";
  if (n === 4) item.text = "_";
  if (n === 5) item.text = "x";
  if (n === 6) Object.defineProperty(item, "text", {get: function() { observed++; return "_x"; }});
  if (n === 7) Object.defineProperty(item, "index", {get: function() { return pos; }, set: function(n) { pos=n; observed++; }});
  if (n === 8) Object.defineProperty(String.prototype,"charCodeAt",{configurable:true,writable:true,value:function(i) { observed++; return i === 1 ? 120 : 32; }});
  if (n === 9) { Object.defineProperty(item,"index",{writable:false}); try {item.move();} catch (e) {return e instanceof TypeError ? -7 : -8;} }
  return +item.move() + observed * 1000;
}
` +
  Array.from(
    { length: 10 },
    (_, i) => "/** @returns {number} */ export function row" + i + "(){ return +witness(" + i + "); }",
  ).join("\n");
const driver =
  "import {" +
  Array.from({ length: 10 }, (_, i) => "row" + i).join(",") +
  "} from './subject.mjs';\n" +
  Array.from({ length: 10 }, (_, i) => "export function run" + i + "():number {return +row" + i + "();}").join("\n");
function plans(src: string) {
  const file = ts.createSourceFile("module.mjs", src, ts.ScriptTarget.ESNext, true, ts.ScriptKind.JS);
  const found: ReturnType<typeof planAsciiSwitch>[] = [];
  function walk(node: ts.Node) {
    if (ts.isWhileStatement(node)) found.push(planAsciiSwitch(node));
    ts.forEachChild(node, walk);
  }
  walk(file);
  return found.filter((x) => x !== undefined);
}
it("derives only observable-free steps and exits from the switch", () => {
  const [plan] = plans(subject);
  expect(plan).toBeDefined();
  function contains(words: readonly number[], c: number) {
    return ((words[c >>> 5]! >>> (c & 31)) & 1) === 1;
  }
  expect([9, 32, 95].every((c) => contains(plan!.consume, c))).toBe(true);
  expect([10, 47, 120].every((c) => !contains(plan!.consume, c))).toBe(true);
  expect([10, 47].every((c) => !contains(plan!.exit, c))).toBe(true);
  expect(contains(plan!.exit, 120)).toBe(true);
  expect(plans(subject.replace("return this.index + this.lines", "return c + this.index + this.lines"))).toHaveLength(
    0,
  );
  expect(plans(subject.replace("case 95:", "case f():"))).toHaveLength(0);
  expect(plans(subject.replace("case 47:", "case 3: let c; break; case 47:"))).toHaveLength(0);
});
it("preserves Unicode, line and comment arms, getters, and replaced methods", async () => {
  const result = await compileMulti({ "subject.mjs": subject, "driver.ts": driver }, "driver.ts", {
    backend: "wasmgc",
    target: "standalone",
    deferTopLevelInit: true,
    optimize: false,
    sourceMap: false,
    allowJs: true,
    skipSemanticDiagnostics: true,
    wholeProgram: { kind: "prepared-program-required", version: 1 },
  });
  if (!result.success) throw new Error(JSON.stringify(result.errors));
  expect(requiredPreparedEmission(result)?.target).toBe("standalone");
  expect(Buffer.from(result.binary).includes("js.object.ascii-switch-exit")).toBe(true);
  const module = new WebAssembly.Module(result.binary as BufferSource);
  expect(WebAssembly.Module.imports(module)).toEqual([]);
  const expected = [3, 104, 502, 3, 1, 0, 4001, 3003, 2001, -7];
  for (const [i, n] of expected.entries()) {
    const { exports } = new WebAssembly.Instance(module);
    (exports.__module_init as () => void)();
    expect((exports["run" + i] as () => number)(), "mode " + i).toBe(n);
  }
}, 45_000);
