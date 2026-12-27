// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { counter } from "./helpers/prepared-wasm-counter.js";
import { runInNewContext } from "node:vm";
import { expect, it, vi } from "vitest";
import { projectMethodSubtypes } from "../src/backend/wasmgc/program/method-subtypes.js";
import * as propertyReads from "../src/backend/wasmgc/program/fused-property-read.js";
import * as emitter from "../src/emit/binary.js";
import { absoluteFuncIndex } from "./helpers/absolute-func-index.js";
import type { Instr, WasmModule } from "../src/ir/types.js";
import { requiredPreparedAbortBodies, requiredPreparedEmission } from "../src/test262/test262-prepared-entry.js";
import { OBJECT_FIELD } from "../src/runtime/wasmgc/values/object-layouts.js";
import { unpackModule } from "../src/wasm/physical/packed-code.js";
import { walkChildren } from "../src/wasm/model/instruction-walk.js";
import { inColumns, inGcForm } from "./helpers/gc-module.js";
import type { NeutralModule } from "./helpers/neutral-programs.js";
import { compileMultiAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { preparedOptions } from "./helpers/prepared-node-agreement.js";

// Real scanner lowering supplies the internal helper's key arguments. Seed both
// own data cells and inherited method cells through ordinary receiver reads.
const subject = `
// Exercise the shared receiver normalizer on primitives, wrappers and objects.
function read(value) { return value.tag; }
Object.defineProperty(Number.prototype, "tag", { get: function() { return 11; } });
Object.defineProperty(String.prototype, "tag", { get: function() { return 12; } });
Object.defineProperty(Boolean.prototype, "tag", { get: function() { return 13; } });
if (read(3) !== 11 || read("a") !== 12 || read(new String("a")) !== 12 || read(true) !== 13) throw 81;
function letter(unit) { return unit >= 97 && unit <= 122; }
var Reader = function(text) { this.stream = text; this.index = 0; };
var methods = Reader.prototype;
${Array.from({ length: 130 }, (_, i) => `methods.slot${i} = ${i};`).join("\n")}
methods.code = function(i) { return this.stream.charCodeAt(i); };
methods.current = function() { return this.code(this.index); };
methods.prime = function() {
  return this.index === this.index && this.stream === this.stream &&
    this.current === this.current && this.code === this.code;
};
methods.scan = function() {
  while (this.index < this.stream.length) {
    var unit = this.current();
    if (letter(unit)) { this.index += 1; }
    else { break; }
  }
  return this.index;
};
/** @param {number} mode
 *  @returns {number} */
function witness(mode) {
  var item = new Reader("abc;"), calls = 0;
  if (!item.prime() || item.scan() !== 3) throw 77;
  if (mode === 10) return item.index;
  item.index = 0;
  if (mode === 1 || mode === 2) {
    item.current = function() { return 59; };
    item.prime();
    if (mode === 2) delete item.current;
  }
  if (mode === 3) {
    // An inherited position is readable but must never become the scan's writable own entry.
    delete item.index; methods.index = 0; item.prime();
  }
  if (mode === 4) methods.current = function() { return 59; };
  if (mode === 5) {
    var original = methods.current;
    Object.defineProperty(methods, "current", { configurable: true, get: function() {
      calls++; delete methods.current; methods.current = original;
      this.index = 1; return this.current;
    }});
  }
  if (mode === 6) {
    Object.defineProperty(item, "index", { writable: false });
    try { item.scan(); } catch (e) { return e instanceof TypeError ? -7 : -8; }
  }
  if (mode === 7) { delete methods.code; methods.code = function(i) { return i === 2 ? 59 : 97; }; }
  if (mode === 8) { delete item.stream; item.stream = "a;"; }
  if (mode === 9) {
    var saved = methods.current;
    delete methods.current;
    try { item.scan(); } catch (e) { if (e instanceof TypeError) calls++; else throw e; }
    methods.current = saved;
  }
  return +item.scan() + calls * 100 + (mode === 3 ? methods.index * 10 : 0);
}
`;
const rows = Array.from({ length: 11 }, (_, i) => "row" + i);
const entries = rows
  .map((name, i) => `/** @returns {number} */ export function ${name}() { return +witness(${i}); }`)
  .join("\n");
const driver =
  `import { ${rows.join(", ")} } from "./subject.mjs";\n` +
  rows.map((name, i) => `export function run${i}(): number { return +${name}(); }`).join("\n");

async function compileReader() {
  const fusion = vi.spyOn(propertyReads, "fusePropertyReads");
  try {
    const result = await compileMultiAfterRpc({ "subject.mjs": subject + entries, "driver.ts": driver }, "driver.ts", {
      ...preparedOptions(),
      skipSemanticDiagnostics: true,
      deferTopLevelInit: true,
    });
    expect(result.errors.map((error) => error.message)).toEqual([]);
    expect(requiredPreparedEmission(result)?.target).toBe("standalone");
    expect(requiredPreparedAbortBodies(result)).toEqual([]);
    const call = fusion.mock.calls.at(-1);
    if (!call) throw new Error("Missing property read fusion");
    const binary = new WebAssembly.Module(result.binary);
    expect(WebAssembly.Module.imports(binary)).toEqual([]);
    for (let mode = 0; mode < rows.length; mode++) {
      const expected = runInNewContext('"use strict";\n' + subject + "\nwitness(" + mode + ")");
      const { exports } = new WebAssembly.Instance(binary);
      (exports.__module_init as () => void)();
      expect((exports["run" + mode] as () => number)(), "mode " + mode).toBe(expected);
    }
    const [original, closed, , , , finalize] = call;
    // Each observation changes a copy of the module before its reads are fused, so the fusion judges that change.
    return (change: (mod: WasmModule) => void) => {
      const mod = structuredClone(closed) as NeutralModule;
      change(mod as unknown as WasmModule);
      // The types of the fused code fit together again only behind the steps for values and methods.
      const fused = projectMethodSubtypes(
        propertyReads.fusePropertyReads(original, mod, inColumns, (packed) => packed, undefined, finalize),
      );
      return inGcForm(unpackModule(fused)) as unknown as WasmModule;
    };
  } finally {
    fusion.mockRestore();
  }
}

// Count actual descriptor reuse, excluding ordinary lookups that populate a cold slot.
function observedReads(
  fuse: Awaited<ReturnType<typeof compileReader>>,
  mismatch?: "method" | "cold" | "key" | "parent" | "reinsert",
) {
  const scannerOf = (mod: WasmModule) => {
    const scanner = mod.functions.find((fn) => fn.name?.endsWith("js.object.advance-ascii-prefix"));
    if (!scanner) throw new Error("Missing compiled prefix scanner");
    return scanner;
  };
  let scans: Instr[] = [];
  const mod = fuse((closed) => {
    const { body } = scannerOf(closed);
    scans = counter(closed, "scans");
    // Keep the installed slot and expected literal, but actually request the stream as the position.
    // Its nonnumeric descriptor forces this helper to defer to the unchanged source loop.
    if (mismatch === "key") body.unshift({ op: "local.get", index: 2 }, { op: "local.set", index: 1 });
    // Populate both slots before asking for the reader under the forwarder's key hint.
    if (mismatch === "method")
      body.unshift(
        scans[0]!,
        { op: "i32.const", value: 2 },
        { op: "i32.eq" },
        {
          op: "if",
          blockType: { kind: "empty" },
          then: [
            { op: "local.get", index: 5 },
            { op: "local.set", index: 3 },
          ],
        },
      );
    body.unshift(...scans);
  });
  // Change the searched parent before both the inline and the ordinary probe.
  // The receiver's original parent cell must never satisfy this lookup.
  if (mismatch === "parent") {
    const block = scannerOf(mod).body.find((op) => op.op === "block");
    if (!block || block.op !== "block") throw new Error("Missing scan region");
    const i = block.body.findIndex((op) => op.op === "struct.get" && op.fieldIdx === OBJECT_FIELD.proto);
    const owner = block.body[i - 1],
      saved = block.body[i + 1];
    if (owner?.op !== "local.get" || saved?.op !== "local.set") throw new Error("Missing scan parent");
    block.body.splice(
      i + 2,
      0,
      scans[0]!,
      { op: "i32.const", value: 1 },
      { op: "i32.gt_u" },
      { op: "if", blockType: { kind: "empty" }, then: [owner, saved] },
    );
  }
  // A scan reads its own cells in place where nothing assigns their key (#8102), and calls the first helper only for a
  // cell it does not find. The second one compares the key.
  for (const [kind, name] of [
    ["known", "__lookup_known_own"],
    ["own", "__lookup_layout_own"],
    ["parent", "__lookup_layout_parent"],
  ] as const) {
    const helper = mod.functions.find((fn) => fn.name === name);
    if (!helper) throw new Error("Missing layout lookup " + name);
    const slow = counter(mod, kind + "Slow");
    const seen = new WeakSet<Instr[]>();
    const instrument = (body: Instr[]) => {
      if (seen.has(body)) return;
      seen.add(body);
      for (let i = body.length - 1; i >= 0; i--) {
        const op = body[i]!;
        walkChildren(op, instrument);
        if (op.op === "call" && mod.functions[absoluteFuncIndex(mod, op.funcIdx)]!.name === "__ordinary_object_findOwn")
          body.splice(i, 0, ...slow);
      }
    };
    instrument(helper.body);
    helper.body.unshift(...counter(mod, kind));
  }
  const { exports } = new WebAssembly.Instance(new WebAssembly.Module(Uint8Array.from(emitter.emitBinary(mod))));
  (exports.__module_init as () => void)();
  if (mismatch === "reinsert") expect((exports.run9 as () => number)()).toBe(103);
  else expect((exports[mismatch === "cold" ? "run10" : "run0"] as () => number)()).toBe(3);
  const count = (name: string) => (exports[name] as WebAssembly.Global).value as number;
  return {
    scans: count("scans"),
    known: count("known"),
    knownSlow: count("knownSlow"),
    own: count("own"),
    ownSlow: count("ownSlow"),
    parent: count("parent"),
    parentSlow: count("parentSlow"),
  };
}

it("shares live receiver descriptors with the scanner and declines mismatched keys and prototypes", async () => {
  const fuse = await compileReader();
  const cold = observedReads(fuse, "cold");
  const valid = observedReads(fuse);
  expect(cold.scans).toBe(1);
  expect(valid.scans).toBe(2);
  // The second scan of a run finds each own cell in place.
  expect(valid.known).toBe(cold.known);
  expect(valid.knownSlow).toBe(cold.knownSlow);
  expect(valid.parentSlow).toBe(cold.parentSlow);
  expect(valid.knownSlow).toBeGreaterThan(0);
  expect(valid.own).toBe(cold.own);
  expect(valid.parentSlow).toBeGreaterThan(0);
  expect(valid.parent).toBe(cold.parent);
  const mismatch = observedReads(fuse, "key");
  expect(mismatch.known).toBe(0);
  expect(mismatch.own).toBeGreaterThan(0);
  expect(mismatch.ownSlow).toBe(mismatch.own);
  expect(mismatch.parent).toBe(0);
  const changedMethod = observedReads(fuse, "method");
  expect(changedMethod.scans).toBe(2);
  expect(changedMethod.own).toBeGreaterThan(0);
  expect(changedMethod.knownSlow + changedMethod.ownSlow).toBe(valid.knownSlow + valid.ownSlow + 1);
  expect(changedMethod.parentSlow).toBe(valid.parentSlow + 1);
  const differentParent = observedReads(fuse, "parent");
  expect(differentParent.parent).toBeGreaterThan(valid.parentSlow);
  expect(differentParent.parentSlow).toBe(differentParent.parent);
  // One lookup must see the deletion, and another must find the new cell.
  expect(observedReads(fuse, "reinsert").parentSlow).toBeGreaterThanOrEqual(valid.parentSlow + 2);
}, 120_000);
