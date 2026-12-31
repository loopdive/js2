// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { runInNewContext } from "node:vm";
import { expect, it, vi } from "vitest";
import * as emitter from "../src/emit/binary.js";
import { walkInstructionDag } from "../src/wasm/model/instruction-walk.js";
import { compileFixture, scanner } from "./helpers/prepared-ascii-scanner.js";
import { lastEmitted } from "./helpers/emitted-module.js";
import { counter } from "./helpers/prepared-wasm-counter.js";

const mutations = [
  "",
  "Object.defineProperty(scan,'pos',{get:function(){this.trace+=11;return 8;}});",
  "Object.defineProperty(scan,'end',{set:function(v){this.trace+=12;this.type=40;}});",
  "Object.defineProperty(scan.options,'locations',{get:function(){scan.trace+=13;scan.type=50;return false;}});",
  "scan.options=scan;scan.locations=false;",
  "Object.defineProperty(scan,'value',{set:function(v){this.trace+=v;}});",
  "var alias = scan.options; alias.locations=true;",
  "scan.options={version:6,locations:true};",
  "Object.defineProperty(scan,'type',{writable:false});",
  "delete scan.value;",
  "Object.defineProperty(scan,'options',{get:function(){this.trace+=11;this.type=70;return {locations:false};}});",
  "Object.freeze(scan);",
  "scan.pos=17;scan.type=31;",
];

// Keep more than sixteen nested accesses on reachable, distinct methods.
const readers = Array.from({ length: 10 }, (_, i) => `extra${i}`);
const program =
  scanner.replace("this.result = 0;", "this.result = 0; this.end = -1; this.type = 1; this.value = 2;").replace(
    /methods\.finish = function\(kind\) \{[\s\S]*?\n\};/,
    `
methods.finish = function(kind, value) {
  this.end = this.pos;
  if (this.options.locations) { this.trace += 17; }
  var old = this.type;
  this.type = kind;
  this.value = value;
  this.update(old);
};
methods.update = function(old) {
  var current = this.type;
  this.trace = this.trace * 31 + old + current + this.end + this.value;
};`,
  ) +
  `
function probe(row) {
  /** @type {any} */ var scan = new Scanner();
  scan.input = "(";
  // Materialize the options table and bind the nested view before warming.
  Object.getOwnPropertyDescriptor(scan.options,"locations");
  ${readers.map((name) => `scan.${name}();`).join("\n")}
  scan.next();
  scan.pos = 5; scan.trace = 0;
  scan.finish(2, 4); scan.finish(3, 5); scan.finish(7, 8);
  ${mutations.map((setup, i) => `if (row === ${i}) { ${setup} }`).join("\n")}
  var result = "ok";
  try { scan.finish(20, 30); } catch (e) { result = e instanceof TypeError ? "TypeError" : "threw"; }
  return result + ":" + scan.end + ":" + scan.type + ":" + scan.value + ":" + scan.trace;
}
function read(value) { return value.tag; }
read(new Number(1)); read(new Boolean(false)); read(new String("s"));
// Exercise the compact record store path. A program with only wide records uses different writes.
function Small() { this.a = 1; this.b = 2; this.c = 3; this.d = 4; }
new Small();
${Array.from({ length: 130 }, (_, i) => `methods.slot${i} = ${i};`).join("\n")}
`;

it("reuses the checked store owner only while the receiver and nested predicate remain valid", async () => {
  // Repeated reads of distinct option keys select the nested receiver view.
  const subject =
    program +
    readers
      .map(
        (name, i) =>
          `methods.${name} = function() { if (this.options.locations) return ${i}; return this.options.version; };`,
      )
      .join("\n");
  const rows = mutations.map((_, i) => i);
  const checks = rows.map((row) => {
    const expected = runInNewContext('"use strict";\n' + subject + `probe(${row});`);
    return `export function check${row}() { return +(probe(${row}) === ${JSON.stringify(expected)}); }`;
  });
  const driver =
    `import { ${rows.map((i) => "check" + i).join(", ")} } from "./scanner.mjs";\n` +
    rows.map((i) => `export function run${i}(): number { return +check${i}(); }`).join("\n");
  const spy = vi.spyOn(emitter, "emitBinary");
  try {
    const result = await compileFixture(subject + checks.join("\n"), driver);
    if (!result.success) throw new Error(JSON.stringify(result.errors));
    const mod = structuredClone(lastEmitted(spy));
    if (!mod) throw new Error("Missing Wasm emission");
    const fn = mod.functions.find((fn) => fn.locals.some((local) => local.name === "storeCursor"));
    if (!fn) throw new Error("Missing guarded store region");
    const active = mod.globals.findIndex((g) => g.name === "checkedNestedView");
    expect(active).toBeGreaterThanOrEqual(0);
    const receiver = fn.locals.find((l) => l.name === "storeReceiver")?.type;
    if (receiver?.kind !== "ref_null") throw Error("missing owner local");
    const stores = counter(mod, "combinedStores");
    const owner = mod.globals.findIndex((g) => g.name === "checkedStoreOwner");
    expect(owner).toBeGreaterThanOrEqual(0);
    const hits = counter(mod, "reusedStores");
    let found = false,
      guarded = false,
      cold = false;
    walkInstructionDag(fn.body, (op) => {
      if (op.op !== "block") return;
      if (op.body.filter((instr) => instr.op === "struct.set").length === 3) {
        op.body.splice(-1, 0, ...stores);
        found = true;
      }
      if (op.body.some((o) => o.op === "global.get" && o.index === owner)) {
        expect(op.body.some((o) => o.op === "global.get" && o.index === active)).toBe(true);
        expect(op.body.filter((o) => o.op === "ref.eq")).toHaveLength(2);
        expect(op.body.some((o) => o.op === "call")).toBe(false);
        op.body.splice(-1, 0, ...hits);
        guarded = true;
      }
      if (!op.body.some((o) => o.op === "if" && o.then.some((x) => x.op === "global.set" && x.index === owner))) return;
      const proof = op.body.findIndex((o) => o.op === "global.get" && o.index === active);
      expect(proof).toBeGreaterThanOrEqual(0);
      const region = op.body.slice(
        proof + 2,
        op.body.findIndex((o, j) => j > proof && o.op === "global.get" && o.index === active),
      );
      expect(region.some((o) => o.op === "ref.eq")).toBe(true);
      expect(region.some((o) => o.op === "ref.cast" && o.typeIdx === receiver.typeIdx)).toBe(false);
      cold = true;
    });
    expect(found).toBe(true);
    expect(guarded).toBe(true);
    expect(cold).toBe(true);
    const binary = new WebAssembly.Module(Uint8Array.from(emitter.emitBinary(mod)));
    for (const i of rows) {
      const { exports } = new WebAssembly.Instance(binary);
      (exports.__module_init as () => void)();
      const result = (exports[`run${i}`] as () => number)();
      expect(result, mutations[i]).toBe(1);
      const commits = (exports.combinedStores as WebAssembly.Global).value;
      const reused = (exports.reusedStores as WebAssembly.Global).value;
      // One full validation, then two warm hits. A final pure payload write
      // still permits the batch, but accessors, flags and aliases do not.
      expect(commits, mutations[i]).toBe(i === 0 || i === mutations.length - 1 ? 4 : 3);
      if (i === 0) expect(reused).toBe(3);
      else if (i !== mutations.length - 1) expect(reused, mutations[i]).toBe(2);
    }
  } finally {
    spy.mockRestore();
  }
}, 180_000);
