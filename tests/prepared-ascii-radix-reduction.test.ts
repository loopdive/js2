// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { runInNewContext } from "node:vm";
import { expect, it, vi } from "vitest";
import * as emitter from "../src/emit/binary.js";
import { planAsciiRadixLoop } from "../src/ir/analysis/ascii-radix-loop.js";
import { ts } from "../src/ts-api.js";
import { walkInstructionDag } from "../src/wasm/model/instruction-walk.js";
import { counter } from "./helpers/prepared-wasm-counter.js";
import {
  compileMulti,
  requiredPreparedAbortBodies,
  requiredPreparedEmission,
} from "../src/test262/test262-prepared-entry.js";
import { lastEmitted } from "./helpers/emitted-module.js";

const source = `
var Reader = function(text) { this.index = 0; this.text = text; this.cfg = { revision: 15 }; this.trace = 0; };
Reader.prototype.convert = function(base, limit) {
  var separators = this.cfg.revision >= 12 && limit === undefined;
  var begin = this.index, sum = 0, recent = 0;
  for (var n = 0, stop = limit == null ? Infinity : limit; n < stop; ++n, ++this.index) {
    var unit = this.text.charCodeAt(this.index), part = void 0;
    if (separators && unit === 95) { this.trace += 3; recent = unit; continue; }
    if (unit >= 97) { part = unit - 97 + 10; }
    else if (unit >= 65) { part = unit - 65 + 10; }
    else if (unit >= 48 && unit <= 57) { part = unit - 48; }
    else { part = Infinity; }
    if (part >= base) { break; }
    recent = unit;
    sum = sum * base + part;
  }
  if (separators && recent === 95) { this.trace += 7; }
  if (this.index === begin || limit != null && this.index - begin !== limit) { return null; }
  return sum + recent / 1000;
};
function probe(row) {
  var reader = new Reader("123;");
  var radix = undefined;
  radix = 10;
  var length = undefined;
  if (row === 1) { reader.text = "aF"; radix = 16; }
  if (row === 2) { reader.text = "1073741824 "; }
  if (row === 3) { reader.text = "1_2_"; }
  if (row === 4) { reader.text = "5\u03b1"; }
  if (row === 5) { reader.text = "2"; radix = 2; }
  if (row === 6) { length = 2; }
  if (row === 7) Object.defineProperty(reader, "cfg", { get:function () { this.trace += 10; return { revision: 15 }; } });
  if (row === 8) {
    var code = String.prototype.charCodeAt;
    String.prototype.charCodeAt = function (offset) { reader.trace += 11; return code.call(this, offset); };
  }
  if (row === 9) {
    var current = 0;
    Object.defineProperty(reader, "index", {
      get: function () { reader.trace += 13; return current; },
      set: function (value) { reader.trace += 17; current = value; },
    });
  }
  if (row === 10) { reader.text = ""; }
  if (row === 11) { reader.text = "1"; length = 2; }
  if (row === 12) { reader.text = "1_2"; length = 3; }
  if (row === 13) { reader.text = "aF66!"; radix = 16; length = 4; }
  if (row === 14) { reader.text = "1z2"; radix = 16; length = 3; }
  if (row === 15) { reader.text = "314159"; reader.index = 2; length = 4; }
  if (row === 16) { reader.text = "1073741824"; length = 10; }
  if (row === 17) { length = 0; }
  if (row === 18) { length = 1.5; }
  if (row === 19) { length = { valueOf:function(){reader.trace+=21;return 2;} }; }
  if (row === 20) { radix = { valueOf:function(){reader.trace+=23;return 10;} }; }
  if (row === 21) { length = null; }
  if (row === 22) { length = 2; Object.defineProperty(reader,"index",{writable:false}); }
  if (row === 23) { reader.text = "2"; radix = 2; length = 1; }
  var sum;
  try { sum = reader.convert(radix, length); }
  catch(e) { sum = e instanceof TypeError ? -33 : -44; }
  return (sum === null ? -100 : sum) + reader.index * 100 + reader.trace * 10000;
}
`;

it("selects a radix reduction while preserving prefix effects, loop misses and the original suffix", async () => {
  const rows = Array.from({ length: 24 }, (_, i) => `row${i}`);
  const subject = source + rows.map((row, i) => `export function ${row}() { return +probe(${i}); }`).join("\n");
  const driver =
    `import { ${rows.join(", ")} } from "./reader.mjs";\n` +
    rows.map((row, i) => `export function test${i}():number { return +${row}(); }`).join("\n");
  const spy = vi.spyOn(emitter, "emitBinary");
  try {
    const result = await compileMulti({ "reader.mjs": subject, "driver.ts": driver }, "driver.ts", {
      backend: "wasmgc",
      target: "standalone",
      deferTopLevelInit: true,
      optimize: false,
      emitWat: true,
      allowJs: true,
      sourceMap: false,
      skipSemanticDiagnostics: true,
      wholeProgram: { kind: "prepared-program-required", version: 1 },
    });
    if (!result.success) throw new Error(JSON.stringify(result.errors));
    expect(requiredPreparedEmission(result)?.target).toBe("standalone");
    expect(requiredPreparedAbortBodies(result)).toEqual([]);
    const captured = lastEmitted(spy);
    if (!captured) throw new Error("Missing compiler emission");
    const instrumented = structuredClone(captured);
    const helpers = instrumented.functions.filter(
      ({ name }) =>
        name.endsWith(":js.object.try-ascii-radix-reduction") ||
        name.endsWith(":js.object.try-ascii-radix-reduction__views"),
    );
    expect(helpers.length).toBeGreaterThan(0);
    const hit = counter(instrumented, "radixHits");
    let found = false;
    for (const helper of helpers)
      walkInstructionDag(helper.body, (op) => {
        if (op.op !== "block" || op.body.at(-1)?.op !== "return") return;
        op.body.splice(-1, 0, ...hit);
        found = true;
      });
    expect(found).toBe(true);
    const module = new WebAssembly.Module(Uint8Array.from(emitter.emitBinary(instrumented)));
    expect(WebAssembly.Module.imports(module)).toEqual([]);
    for (const [i] of rows.entries()) {
      const { exports } = new WebAssembly.Instance(module);
      (exports.__module_init as () => void)();
      expect((exports[`test${i}`] as () => number)(), `variant ${i}`).toBe(
        runInNewContext('"use strict";\n' + `${source}\nprobe(${i});`),
      );
      expect((exports.radixHits as WebAssembly.Global).value, `hit ${i}`).toBe(
        [0, 1, 6, 7, 13, 15].includes(i) ? 1 : 0,
      );
    }
  } finally {
    spy.mockRestore();
  }
}, 180_000);

it("declines loop-local parameter aliases, private cursors, and shadowed Infinity", () => {
  const loopSource = source.slice(0, source.indexOf("function probe"));
  const cases = [
    loopSource,
    loopSource.replace("function(base, limit)", "function(base, limit, n)"),
    loopSource.replace("function(base, limit)", "function(base, limit, sum)"),
    loopSource.replace("var begin", "var Infinity = 17; var begin"),
    loopSource.replaceAll("this.index", "this.#index"),
    loopSource.replace("if (separators && recent", "var escapes = () => n; if (separators && recent"),
  ];
  for (const [i, text] of cases.entries()) {
    const name = "radix-plan-probe.js";
    const options = { allowJs: true, noEmit: true, target: ts.ScriptTarget.ESNext };
    const host = ts.createCompilerHost(options);
    const original = host.getSourceFile.bind(host);
    host.getSourceFile = (file, language, onError, create) =>
      file === name ? ts.createSourceFile(file, text, language, true) : original(file, language, onError, create);
    const program = ts.createProgram([name], options, host);
    let loop: ts.ForStatement | undefined;
    function visit(node: ts.Node) {
      if (ts.isForStatement(node)) loop = node;
      else ts.forEachChild(node, visit);
    }
    visit(program.getSourceFile(name)!);
    if (!loop) throw new Error("Missing test loop");
    expect(!!planAsciiRadixLoop(loop, program.getTypeChecker()), `planner case ${i}`).toBe(i === 0);
  }
});
