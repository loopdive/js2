// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { preparedPresentationPolicy } from "../src/compiler/prepared-provider-census.js";
import type { IrInstr } from "../src/ir/core/nodes.js";
import { prepareWholeIrProgram } from "../src/ir/prepared-program/program-preparation.js";
import { freshOrdinaryRecordSlots } from "../src/ir/program/fresh-ordinary-record-plan.js";
import { deriveNativeObjectAccessRequirements } from "../src/ir/program/native-object-access-requirements.js";
import { compile, requiredPreparedEmission } from "../src/test262/test262-prepared-entry.js";
import { instantiatePreparedArtifact } from "../src/test262/test262-prepared-runtime.js";
import { runnerOptions, yieldToRpc } from "./helpers/prepared-node-agreement.js";
import { frozenFixture, isolatedProgramCopy } from "./helpers/rebuilt-prepared-data.js";
import { requireProgram, sourceInput } from "./helpers/typed-program-fixtures.js";

const initializer = "js.object.try-initialize-fresh";
const constructorSource = `
"use strict";
var Sample = function Sample() {
  this.aa = this.ai = this.aq = this.ay = this.aI = -1;
};
// Keep the receiver dynamic. Direct construction can lower the five writes to typed class fields.
function create(C) { return Reflect.construct(C, []); }
`;

async function run(source: string): Promise<string> {
  await yieldToRpc();
  const result = await compile(source, { ...runnerOptions(), emitWat: true });
  expect(result.errors).toEqual([]);
  expect(requiredPreparedEmission(result)).toBeDefined();
  const artifact = instantiatePreparedArtifact(result);
  expect(WebAssembly.Module.imports(new WebAssembly.Module(result.binary.slice()))).toEqual([]);
  (artifact.instance.exports.__module_init as () => void)();
  return result.wat!;
}

describe("Prepared fresh ordinary record initialization", () => {
  it("initializes colliding keys and keeps the original descriptor and setter behavior", async () => {
    const wat = await run(`
${constructorSource}

var normal = create(Sample);
var firstKeys = Object.keys(normal);
if (firstKeys.length !== 5 || firstKeys[0] !== "aI" || firstKeys[1] !== "ay" ||
    firstKeys[2] !== "aq" || firstKeys[3] !== "ai" || firstKeys[4] !== "aa") throw 1;
var d = Object.getOwnPropertyDescriptor(normal, "aq");
if (d.value !== -1 || !d.writable || !d.enumerable || !d.configurable) throw 2;
normal.after = 4;
normal.aq = 3;
if (normal.aI !== -1 || normal.aa !== -1 || normal.aq !== 3 || normal.after !== 4) throw 3;

var borrowed = { stable: 7 };
borrowed.applyWrites = Sample;
borrowed.applyWrites();
// Enumerating this receiver exercises the ordinary record path even with sealed layout inference.
if (Object.keys(borrowed).join() !== "stable,applyWrites,aI,ay,aq,ai,aa") throw 9;
if (borrowed.stable !== 7 || borrowed.aq !== -1) throw 4;

var traces = { total: 0 };
Object.defineProperty(Sample.prototype, "aq", {
  set: function (v) {
    if (this.ay !== -1 || this.ai !== undefined) throw 8;
    this.notes = v;
    traces.total = traces.total + 1;
  },
  configurable: true
});
var inheriting = create(Sample);
if (traces.total !== 1 || inheriting.notes !== -1 || inheriting.aq !== undefined ||
    Object.getOwnPropertyDescriptor(inheriting, "aq") !== undefined || inheriting.ai !== -1) throw 5;

delete Sample.prototype.aq;
var captured;
Object.defineProperty(Sample.prototype, "aI", {
  set: function (v) { captured = this; traces.total = traces.total + v; },
  configurable: true
});
Object.defineProperty(Sample.prototype, "aq", { value: 9, writable: false, configurable: true });
var failed = false;
try { create(Sample); } catch (e) { failed = true; }
if (!failed || captured.ay !== -1 || captured.ai !== undefined ||
    Object.getOwnPropertyDescriptor(captured, "aq") !== undefined || captured.aq !== 9 ||
    traces.total !== 0) throw 6;

delete Sample.prototype.aI;
var readonlyOnly = false;
try { create(Sample); } catch (e) { readonlyOnly = true; }
if (!readonlyOnly) throw 7;
`);
    const functions = wat.split(/^ {2}\(func /gm).slice(1);
    const index = functions.findIndex((fn) => fn.split("\n", 1)[0]?.includes(`source-objects:${initializer}`));
    expect(index).toBeGreaterThanOrEqual(0);
    expect(functions[index]!.match(/\barray\.set\b/g)).toHaveLength(5);
    expect(functions.some((fn) => fn.includes(`call ${index}\n`))).toBe(true);
  }, 180_000);

  it("batches three precomputed values and preserves ordered setter and strict-write effects", async () => {
    const wat = await run(`
"use strict";
function NodeLike(pos) { this.type = ""; this.start = pos; this.end = 0; }
function make(C,p) {return new C(p);}
var plain=make(NodeLike,37);
if (plain.type !== "" || plain.start !== 37 || plain.end !== 0) throw 1;
var keys = Object.keys(plain);
if (keys.length !== 3 || keys[0] !== "type" || keys[1] !== "start" || keys[2] !== "end") throw 2;
var seen=0; var observed;
Object.defineProperty(NodeLike.prototype,"start",{configurable:true,set:function(v) {
  observed=this; if(this.type!=="" || Object.getOwnPropertyDescriptor(this,"end")!==undefined) throw 3;
  seen=v;
}});
var other=make(NodeLike,91);
if(seen!==91 || observed!==other || other.end!==0 || Object.getOwnPropertyDescriptor(other,"start")!==undefined) throw 4;
Object.defineProperty(NodeLike.prototype,"end",{value:12,writable:false,configurable:true});
var threw=false;try{make(NodeLike,42)}catch(e){threw=true}
if(!threw||seen!==42||observed.type!==""||observed.end!==12||Object.getOwnPropertyDescriptor(observed,"end")!==undefined) throw 5;
`);
    const functions = wat.split(/^ {2}\(func /gm).slice(1);
    const index = functions.findIndex((fn) =>
      fn.split("\n", 1)[0]?.includes("source-objects:js.object.try-initialize-fresh-three"),
    );
    expect(index).toBeGreaterThanOrEqual(0);
    expect(functions[index]!.match(/\barray\.set\b/g)).toHaveLength(3);
    expect(functions.some((fn) => fn.includes(`call ${index}\n`))).toBe(true);
  }, 180_000);

  it("leaves a duplicate key and an intervening call in their original order", async () => {
    const wat = await run(`
      "use strict";
      var Duplicate = function() {
        this.a = this.b = this.c = this.d = this.a = -2;
      };
      var WithEffect = function () {
        this.a = this.b = -1;
        mark(this);
        this.c = this.d = this.e = -1;
      };
      function mark(object) {
        if (object.a === -1 && object.c === undefined) object.marker = 1;
      }
      function create(C) { return new C(); }
      var d = create(Duplicate);
      var e = create(WithEffect);
      if (Object.keys(d).length !== 4 || d.a !== -2 || d.d !== -2 || e.marker !== 1 || e.e !== -1) throw 1;
    `);
    expect(wat).not.toContain(initializer);
  }, 180_000);

  it("refuses a projected initializer whose new key and matching slot plan differ from the semantic program", () => {
    const policy = preparedPresentationPolicy("wasmgc", "standalone");
    const original = requireProgram(
      prepareWholeIrProgram({
        ...sourceInput({ "./entry.ts": constructorSource + "var result = create(Sample);" }),
        policy,
        runtimePolicies: [policy],
        nativeStringValueProjection: "standalone-native",
      }),
    );
    const access = deriveNativeObjectAccessRequirements(original, original.runtime[0]!);
    const keys = ["aI", "ay", "aq", "ai", "aa"];
    const actualSlots = freshOrdinaryRecordSlots(keys);
    const replacementSlots = freshOrdinaryRecordSlots(["changed", ...keys.slice(1)]);
    expect(replacementSlots).toBeTypeOf("number");
    expect(replacementSlots).not.toBe(actualSlots);
    expect(access.uses.find((use) => use.feature === initializer)?.selector).toBe(actualSlots);

    const { program, projection } = isolatedProgramCopy(original);
    const block = projection.prepared.functions
      .flatMap((fn) => fn.blocks)
      .find((block) =>
        block.instrs.some((instruction) => instruction.kind === "call" && instruction.target.name === initializer),
      );
    if (!block) throw Error("missing projected batch initializer");
    const instructions = block.instrs as IrInstr[];
    const keyIndex = instructions.findIndex(
      (instruction) => instruction.kind === "string.const" && instruction.value === keys[0],
    );
    const slotIndex = instructions.findIndex(
      (instruction) =>
        instruction.kind === "const" && instruction.value.kind === "i32" && instruction.value.value === actualSlots,
    );
    const key = instructions[keyIndex];
    const slot = instructions[slotIndex];
    if (key?.kind !== "string.const" || slot?.kind !== "const" || replacementSlots === undefined)
      throw Error("missing projected key or packed slots");
    instructions[keyIndex] = { ...key, value: "changed" };
    instructions[slotIndex] = { ...slot, value: { kind: "i32", value: replacementSlots } };
    expect(() => deriveNativeObjectAccessRequirements(frozenFixture(program), projection)).toThrow(
      "fresh record initializer keys changed across projection",
    );
  }, 180_000);
});
