// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { openWholeFileFunction } from "../src/ir-option/whole-file-function.js";
import { runWasiCommand } from "./helpers/wasi-command.js";

const opens = (text: string, isModuleOnly = false) => openWholeFileFunction(text, isModuleOnly) !== undefined;

/** What Node prints for the Script `source`. */
function printedByNode(source: string): string {
  const folder = mkdtempSync(join(tmpdir(), "js2-script-"));
  try {
    const file = join(folder, "program.js");
    writeFileSync(file, source);
    const run = `require("vm").runInThisContext(require("fs").readFileSync(${JSON.stringify(file)}, "utf8"))`;
    const { stdout, stderr } = spawnSync(process.execPath, ["-e", run], { encoding: "utf8" });
    expect(stderr).toBe("");
    return stdout;
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

describe("#9912 a function that wraps the whole file", () => {
  it("is opened with its length and lines unchanged", () => {
    const text = "var started = 1;\n(() => {\n  var a = 1\n  function f() { return a }\n  console.log(f())\n})();\n";
    const { text: opened, globalNames } = openWholeFileFunction(text, false)!;
    expect(globalNames).toEqual(["started"]);
    expect(opened).toHaveLength(text.length);
    const lines = text.split("\n");
    expect(opened.split("\n").slice(2, 5)).toEqual(lines.slice(2, 5));
    expect(opened.indexOf("function f")).toBe(text.indexOf("function f"));
  });

  it.each([
    ["(function () { var a = 1; })();"],
    ["(function () { var a = 1; }());"],
    ["!function () { var a = 1; }();"],
    ["void function () { var a = 1; }();"],
    ["(() => { var a = 1; })();"],
    ['(() => { "use strict"; var a = 1; })();'],
    ['"use strict"; (() => { { function f() {} } })();'],
    ["(() => { var await = 1; })();"],
    ['(() => { "use strict"; { function f() {} } })();'],
    ["(() => { var list = [1]; function add(x) {} for (var i = 0; i < list.length; i++) add(list[i]); })();"],
    ["(() => { function f() { var s = 0; for (var i = 0; i < 9; i++) s += i; } })();"],
    ["(() => { var wrap = { a(exports, module) { module.exports = 1 } }, kind = typeof module; })();"],
    ["(() => { var module = {}; module.exports = 1; })();"],
    ["(() => { var Lib = {}; globalThis.Lib = Lib; })();"],
    ["(() => { function f() { return this; } f(); })();"],
  ])("opens %s", (text) => expect(opens(text)).toBe(true));

  it("leaves a module its goal", () => {
    expect(openWholeFileFunction("export {}; (() => { var a = 1; })();", true)).not.toHaveProperty("globalNames");
  });

  it.each([
    ["no such call", "var a = 1; (() => { a; });"],
    ["two of them", "(() => { var a; })(); (() => { var b; })();"],
    ["arguments", "(() => { var a; })(1);"],
    ["parameters", "((x) => { var a; })();"],
    ["a function that can call itself", "(function f() { var a; })();"],
    ["an async one", "(async () => { var a; })();"],
    ["a generator", "(function* () { var a; })();"],
    ["its own `this`", "(function () { this.a = 1; })();"],
    ["the `this` of the file", "(() => { this.a = 1; })();"],
    ["its own `arguments`", "(function () { var a = arguments; })();"],
    ["`new.target`", "(function () { var a = new.target; })();"],
    ["a `return`", "(() => { var a; if (a) return; a = 1; })();"],
    ["an expression as its body", "(() => 1)();"],
    ["direct eval", "(() => { var a; eval('a'); })();"],
    ["strict code between sloppy code", 'var b; (() => { "use strict"; var a; })();'],
    ["a function in a block of sloppy code", "(() => { { function f() {} } })();"],
    ["a function outside", "function g() {} (() => { var a; })();"],
    ["one name inside and outside", "var a; (() => { var a; })();"],
    ["an inner name outside", "typeof a; (() => { var a; })();"],
    ["an inner name of a built-in", "(() => { var Array = 1; })();"],
    ["a loop that only computes", "(() => { var s = 0; for (var i = 0; i < 9; i++) s += i; })();"],
    ["one that calls now and then", "(() => { function f() {} for (var i = 0; i < 9; i++) if (i > 5) f(); })();"],
    [
      "one that computes with a call",
      "(() => { function f() {} var s = 0; for (var i = 0; i < 9; i++) s += f(); })();",
    ],
    ["an unknown `exports`", "(() => { var a = 1; exports.a = a; })();"],
    ["an unknown `module`", "(() => { var a = 1; module.exports = a; })();"],
    ["one in a loop over calls", "(() => { function f() {} for (;;) { f(); while (1); } })();"],
    ["a resource", "(() => { using a = null; })();"],
    ["a Script that imports", "(() => { var a; import('./b.mjs'); })();"],
    ["an `await` outside an async function", "export {}; (() => { await 1; })();"],
    ["`caller`", "(() => { function f() { return f.caller } })();"],
    ["a write in front of it", "++function () { var a; }();"],
    ["a syntax error", "(() => { var a = ; })();"],
  ])("leaves %s", (_, text) => expect(opens(text)).toBe(false));

  it("leaves a Script behind a bridge", () => {
    expect(opens("(() => { var a = 1; })();", true)).toBe(false);
  });

  it("does the same as before", async () => {
    const source = `
var started = 5
this.byThis = 6
!function () {
  var hidden = 1, name1 = "n";
  let lexical = 2;
  class Shape { area() { return hidden } }
  function Node(kind) { this.kind = kind; this.end = 0 }
  Node.prototype.close = function (end) { this.end = end; return this };
  function sloppyThis() { return this === globalThis }
  function mapped(a) { arguments[0] = 9; return a }
  function block() { { function late() { return 3 } } return late() }
  implicit = 4;
  console.log(started, byThis, globalThis.started, typeof globalThis.hidden, typeof globalThis.Node, "name1" in globalThis);
  console.log(sloppyThis(), mapped(1), block(), new Shape().area(), lexical, hoisted());
  console.log(globalThis.implicit, Object.keys(globalThis).includes("implicit"), delete globalThis.implicit, typeof implicit);
  console.log(new Node("a").close(7).end, Node.name, sloppyThis.toString());
  try { early; } catch (e) { console.log(e.name) }
  let early = 1;
  started = 8;
  function hoisted() { return typeof hidden }
}()
console.log(started, globalThis.started, typeof hiddenToo, globalThis.byThis);
`;
    expect(opens(source)).toBe(true);
    const { out } = await runWasiCommand(source, { compile: { fileName: "program.js" } });
    expect(out).toBe(printedByNode(source));
  }, 120_000);

  it("keeps a name apart from the same key of the global object", async () => {
    const source = `
this.byThis = 6;
(() => {
  var byThis = 1, text = 2, defined = 3, Lib = { a: 1 };
  function called() { return 4 }
  globalThis.Lib = Lib;
  globalThis.text = "text";
  globalThis.called = () => 5;
  Object.defineProperty(globalThis, "defined", { value: "d" });
  console.log(byThis, text + 1, called(), defined, typeof module);
})();
console.log(globalThis.byThis, globalThis.text.length, globalThis.called(), globalThis.defined, globalThis.Lib.a);
`;
    expect(opens(source)).toBe(true);
    const { out } = await runWasiCommand(source, { compile: { fileName: "program.js" } });
    expect(out).toBe("1 3 4 3 undefined\n6 4 5 d 1\n");
  }, 120_000);

  it("does the same as before in a module with exports", async () => {
    const source = `
let count = 1;
export function read() { return count }
export let late;
(function () {
  var inner = 2;
  function helper() { return inner + count }
  count = helper();
  late = typeof helper;
})();
console.log(read(), late, typeof globalThis.inner);
`;
    expect(openWholeFileFunction(source, false)).toBeDefined();
    const { out } = await runWasiCommand(source, { compile: { fileName: "program.js" } });
    expect(out).toBe("3 function undefined\n");
  }, 120_000);
});
