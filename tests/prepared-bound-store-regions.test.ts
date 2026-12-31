// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { runInNewContext } from "node:vm";
import { expect, it, vi } from "vitest";
import * as emitter from "../src/emit/binary.js";
import { OBJECT_FIELD, PROP_ENTRY_FIELD } from "../src/runtime/wasmgc/values/object-layouts.js";
import { walkInstructionDag } from "../src/wasm/model/instruction-walk.js";
import { lastEmitted } from "./helpers/emitted-module.js";
import { compileFixture, scanner } from "./helpers/prepared-ascii-scanner.js";
import { counter } from "./helpers/prepared-wasm-counter.js";

const mutations = [
  "",
  "Object.defineProperty(scan,'pos',{get:function(){this.trace+=11;return 8;}});",
  "Object.defineProperty(scan,'end',{set:function(v){this.trace+=12;this.type=40;}});",
  "Object.defineProperty(scan.options,'locations',{get:function(){scan.trace+=13;scan.type=50;return false;}});",
  "scan.options=scan;scan.locations=false;",
  "Object.defineProperty(scan,'type',{set:function(v){this.trace+=14;this.value=60;}});",
  "Object.defineProperty(scan,'value',{writable:false});",
  "scan.options.locations=true;",
  "var update=methods.update;Object.defineProperty(scan,'update',{get:function(){this.trace+=15;this.type=90;return update;}});",
  "delete scan.end;Object.defineProperty(methods,'end',{set:function(v){this.trace+=16;this.type=80;}});",
  "scan.pos=null;",
  "scan.type=null;",
  "Object.defineProperty(scan,'type',{writable:false});",
  "Object.defineProperty(scan,'end',{writable:false});",
  "Object.defineProperty(scan,'value',{set:function(v){this.trace+=v;}});",
  "delete scan.pos;Object.defineProperty(methods,'pos',{get:function(){this.trace+=19;return 9;}});",
  "scan.options=null;",
  "var old=scan.options;Object.defineProperty(scan,'options',{get:function(){this.trace+=20;return old;}});",
  "var old=scan.options;delete scan.options;Object.defineProperty(methods,'options',{get:function(){this.trace+=21;return old;}});",
  "scan.fresh=42;",
  "Object.preventExtensions(scan);",
  "Object.freeze(scan);",
  "methods.update=function(old){this.trace=this.trace+old+this.value+123;};scan.fresh=9;",
  "var plain=Object.create(Object.create(Object.getPrototypeOf(scan)));plain.trace=0;plain.type=3;plain.value=1;plain.options={locations:false};plain.pos=8;plain.end=4;plain.finish(7,8);scan.trace+=plain.trace;scan.fresh=9;",
  "Object.defineProperty(scan.options,'locations',{configurable:true,get:function(){delete this.locations;this.locations=false;scan.fresh=2;scan.finish(9,11);Object.defineProperty(scan,'type',{writable:false});return false;}});",
];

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
// Regions of stores are for programs with compact records; those with wide records write fields another way (#9685).
function Small() { this.a = 1; this.b = 2; this.c = 3; this.d = 4; }
new Small();
${Array.from({ length: 130 }, (_, i) => `methods.slot${i} = ${i};`).join("\n")}
`;

it("combines the own copy and pair only across a benign false field, preserving mutations and callbacks", async () => {
  const expected = mutations.map((_, i) => runInNewContext('"use strict";\n' + program + `probe(${i});`));
  const checks = expected.map(
    (value, i) => `export function check${i}() { return +(probe(${i}) === ${JSON.stringify(value)}); }`,
  );
  const names = expected.map((_, i) => `check${i}`);
  const driver =
    `import { ${names.join(", ")} } from "./scanner.mjs";\n` +
    names.map((name, i) => `export function run${i}(): number { return +${name}(); }`).join("\n");
  const spy = vi.spyOn(emitter, "emitBinary");
  try {
    const result = await compileFixture(program + checks.join("\n"), driver);
    if (!result.success) throw new Error(JSON.stringify(result.errors));
    const mod = structuredClone(lastEmitted(spy)!);
    const fn = mod.functions.find((fn) => fn.locals.some((local) => local.name === "storeCursor"));
    if (!fn) throw new Error("Missing guarded store region");
    const descriptor = fn.locals.find((local) => local.name === "storeCell")?.type;
    if (descriptor?.kind !== "ref_null") throw new Error("Missing combined writable descriptor locals");
    const stores = counter(mod, "combinedStores");
    const validated = counter(mod, "storeValidations");
    let found = false;
    walkInstructionDag(fn.body, (op) => {
      if (
        op.op !== "block" ||
        op.body.at(-1)?.op !== "br" ||
        op.body.filter((instr) => instr.op === "struct.set").length !== 3
      )
        return;
      // The nested option stays live. Only a cold batch must prove
      // data for the source and writability for all three destinations.
      const checks = (ops: typeof op.body) =>
        ops.filter(
          (instr) =>
            instr.op === "struct.get" &&
            instr.typeIdx === descriptor.typeIdx &&
            instr.fieldIdx === PROP_ENTRY_FIELD.flags,
        );
      expect(checks(op.body)).toHaveLength(1);
      const proof = op.body.find((step) => step.op === "if" && checks(step.then).length === 4);
      if (proof?.op !== "if") throw new Error("Missing cold store proof");
      const publish = proof.then.at(-1);
      if (publish?.op !== "struct.set") throw Error("missing checked store owner");
      const receiver = fn.locals.find((l) => l.name === "storeReceiver")?.type;
      if (receiver?.kind !== "ref_null") throw Error("missing owner local");
      const flags = (o: (typeof op.body)[number]) =>
        o.op === "struct.get" && o.typeIdx === receiver.typeIdx && o.fieldIdx === OBJECT_FIELD.flags;
      expect(proof.then.some(flags)).toBe(true);
      expect(proof.else?.some(flags)).toBe(true);
      const warm = op.body.slice(0, op.body.indexOf(proof));
      expect(warm.some(flags)).toBe(false);
      expect(
        warm.some((o) => o.op === "struct.get" && o.typeIdx === publish.typeIdx && o.fieldIdx === publish.fieldIdx),
      ).toBe(true);
      expect(warm.at(-2)?.op).toBe("ref.eq");
      proof.then.push(...validated);
      op.body.splice(-1, 0, ...stores);
      found = true;
    });
    expect(found).toBe(true);
    const binary = new WebAssembly.Module(Uint8Array.from(emitter.emitBinary(mod)));
    for (const [i] of mutations.entries()) {
      const { exports } = new WebAssembly.Instance(binary);
      (exports.__module_init as () => void)();
      expect((exports[`run${i}`] as () => number)()).toBe(1);
      if (i === 0) expect((exports.storeValidations as WebAssembly.Global).value).toBe(1);
      // Three explicit warm-up calls reach the checked region before the final probe.
      expect((exports.combinedStores as WebAssembly.Global).value, "row " + i).toBe(i === 0 ? 4 : 3);
    }
  } finally {
    spy.mockRestore();
  }
}, 180_000);
