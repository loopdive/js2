// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { runInNewContext } from "node:vm";
import { expect, it, vi } from "vitest";
import { deadScratch } from "../src/backend/wasmgc/program/method-region.js";
import * as emitter from "../src/emit/binary.js";
import { absoluteFuncIndex } from "./helpers/absolute-func-index.js";
import type { Instr, WasmModule } from "../src/ir/types.js";
import { requiredPreparedAbortBodies, requiredPreparedEmission } from "../src/test262/test262-prepared-entry.js";
import { walkChildren, walkInstructionDag } from "../src/wasm/model/instruction-walk.js";
import { indexPhysicalTypes } from "../src/wasm/physical/type-layout.js";
import { compileFixture, scanner } from "./helpers/prepared-ascii-scanner.js";
import { counter } from "./helpers/prepared-wasm-counter.js";
import { lastEmitted } from "./helpers/emitted-module.js";

const skip = `methods.skip = function() {
  done: while (this.pos < this.input.length) {
    var ch = this.input.charCodeAt(this.pos);
    switch (ch) {
      case 32: case 9: ++this.pos; break;
      case 10: this.trace++; ++this.pos; break;
      case 12: ++this.pos; if (this.options.locations) { this.trace++; } break;
      case 47: this.trace += 2; this.pos += 4; break;
      default: break done;
    }
  }
};`;
const prefix = scanner
  .replace("{override: null}", "{override: null, preserve: false}")
  .replace("methods.skip = function() {};", skip)
  .replace("this.skip();", "if (!context || !context.preserve) { this.skip(); }");

// The original method runs on a source miss. Replaced methods and a true preserve flag bypass it too.
const cases = [
  ["ok", ""],
  ["ok", "delete methods.current; methods.current = old;"],
  ["ok", "scan.current = function(){this.trace++;return 98;};"],
  ["ok", "delete methods.current;"],
  ["ok", "Object.defineProperty(methods,'current',{get:function(){this.trace++;this.input='  a';return old;}});"],
  ["ok", "Object.defineProperty(scan,'current',{get:function(){this.trace++;throw 7;}});"],
  ["ok", "Object.defineProperty(methods,'dispatch',{get:function(){this.trace++;throw 8;}});"],
  ["ok", "methods.current=function(){this.trace++;return 99;};"],
  ["ok", "scan.input='  ('; Object.defineProperty(methods,'other',{get:function(){this.trace++;throw this.pos;}});"],
  ["ok", "Object.defineProperty(methods,'current',{get:function(){this.trace+=11;return old;}});"],
  ["ok", "Object.defineProperty(scan,'current',{get:function(){this.trace+=17;return old;}});"],
  ["ok", "Object.defineProperty(methods,'current',{value:undefined});"],
  [
    "ok",
    "delete methods.current; Object.defineProperty(methods,'current',{get:function(){this.trace+=23;return old;}});",
  ],
  ["ok", "scan.current=old; delete scan.current; scan.current=function(){this.trace+=19;return 98;};"],
  ["ok", "scan.skip = function(){this.trace+=31;this.pos=3;};"],
  ["ok", "methods.skip = function(){this.trace+=43;this.pos=3;};"],
  [
    "ok",
    "var original = methods.skip; Object.defineProperty(methods,'skip',{get:function(){this.trace++;return original;}});",
  ],
  ["ok", "Object.defineProperty(scan,'skip',{get:function(){throw 71;}});"],
  ["ok", "var original = methods.skip; delete methods.skip; methods.skip = original;"],
  ["ok", "scan.context.preserve = true; Object.defineProperty(scan,'skip',{get:function(){throw 89;}});"],
  ["relink", "Object.setPrototypeOf(methods.current, null);"],
] as const;
const subject =
  prefix +
  `
methods.advance = function(a,b) {
  var old = this.pos;
  this.pos = a;
  this.start = b;
  return old;
};
methods.checkMethods = function() {
 return this.current && this.unit && this.dispatch && this.skip && this.other && this.input && this.options && this.context && this.next && this.finish;
};
// Keep primitive wrappers reachable to exercise the fused property reader.
function read(value) { return value.tag; }
read(new Number(1)); read(new Boolean(false)); read(new String("s"));
${Array.from({ length: 130 }, (_, i) => `methods.slot${i} = ${i};`).join("\n")}
function witness(row) {
  var old=methods.current;
  /** @type {any} */ var scan = new Scanner();
  if (!scan.checkMethods()) throw 77;
  scan.input = "   a";
  scan.next(); scan.pos=0; scan.start=-1; scan.trace=0; scan.result=0;
  scan.next(); scan.pos=0; scan.start=-1; scan.trace=0; scan.result=0;
  ${cases.map(([, setup], i) => `if (row === ${i}) { ${setup} }`).join("\n")}
  var result;
  try { result = scan.next(); }
  catch (e) { result = e instanceof TypeError ? "TypeError" : "caught" + e; }
  var item = new Scanner();
  var first = item.advance(3,5), second = item.advance(7,11);
  var state = first + ":" + second + ":" + item.pos + ":" + item.start;
  Object.defineProperty(item, "start", {set:function(v){this.trace += v + this.pos;}});
  var third = item.advance(13,17);
  return state + ":" + third + ":" + item.trace + "|" + scan.start + "|" + scan.pos + "|" + scan.result + "|" + scan.trace + "|" + result;
}
`;

async function compileScanner(program = subject) {
  const names = cases.map((_, i) => "row" + i);
  const rows = names.map((name, i) => {
    const expected = runInNewContext('"use strict";\n' + program + "\nwitness(" + i + ");");
    return `export function ${name}() { return +(witness(${i}) === ${JSON.stringify(expected)}); }`;
  });
  const driver =
    `import { ${names.join(", ")} } from "./scanner.mjs";\n` +
    names.map((name, i) => `export function run${i}(): number { return +${name}(); }`).join("\n");
  const spy = vi.spyOn(emitter, "emitBinary");
  try {
    const result = await compileFixture(program + rows.join("\n"), driver);
    if (!result.success) throw new Error(JSON.stringify(result.errors));
    expect(requiredPreparedEmission(result)?.target).toBe("standalone");
    expect(requiredPreparedAbortBodies(result)).toEqual([]);
    const mod = new WebAssembly.Module(result.binary as BufferSource);
    expect(WebAssembly.Module.imports(mod)).toEqual([]);
    for (const [i] of cases.entries()) run(mod, i);
    return structuredClone(lastEmitted(spy)!);
  } finally {
    spy.mockRestore();
  }
}

function run(mod: WebAssembly.Module, i: number) {
  const { exports } = new WebAssembly.Instance(mod);
  (exports.__module_init as () => void)();
  expect((exports["run" + i] as () => number)(), cases[i]![1]).toBe(1);
  return (key: string) => (exports[key] as WebAssembly.Global).value as number;
}

function observe(mod: WasmModule, forceMiss = false) {
  const exit = mod.functions.findIndex((fn) => fn.name.endsWith("js.object.ascii-switch-exit"));
  const projectedExit = mod.functions.findIndex((fn) => fn.name.endsWith("js.object.ascii-switch-exit__views"));
  const region = mod.functions.find((fn) => fn.name.endsWith("js.object.try-ascii-token-region"));
  if (exit < 0 || !region) throw new Error("Missing cursor helpers");
  // Count method entries, not iterations of the switch or the native ABI adapter.
  const callers = mod.functions.filter((fn, i) => {
    if (i === exit || i === projectedExit) return false;
    let calls = false;
    walkInstructionDag(fn.body, (op) => {
      if (op.op === "call" && [exit, projectedExit].includes(absoluteFuncIndex(mod, op.funcIdx))) calls = true;
    });
    return calls;
  });
  expect(callers).toHaveLength(1);

  expect(region.body.at(-1)).toMatchObject({ op: "i32.const", value: -1 });
  const writes = mod.functions.filter((fn) => {
    const slow = fn.body.at(-1);
    return (
      fn.name?.startsWith("__write_bound_group_") &&
      slow?.op === "call" &&
      mod.functions[absoluteFuncIndex(mod, slow.funcIdx)]?.name?.endsWith("js.object.try-replace-data-pair")
    );
  });
  expect(writes).toHaveLength(1);
  const write = writes[0]!;
  const entry = counter(mod, "writes"),
    fastWrite = counter(mod, "fastWrites");
  write.body.unshift(...entry);
  walkInstructionDag(write.body, (op) => {
    if (op.op === "block" && op.body.at(-1)?.op === "return") op.body.splice(-1, 0, ...fastWrite);
  });
  const types = indexPhysicalTypes(mod.types).entries;
  const receiverType = types.find(({ definition }) => definition.name === "$MethodReceiver");
  if (receiverType?.definition.kind !== "struct") throw new Error("Missing shared receiver layout");
  const resolved = receiverType.definition.fields.find((field) => field.name === "resolved")?.type;
  if (resolved?.kind !== "ref") throw new Error("Missing non-null private receiver fields");
  const viewType = resolved.typeIdx;
  const receiverViews = new Set<number>();
  const initializedViews = new Set<number>();
  const missVector = mod.globals.findIndex((global) => global.name === "unresolvedLayout");
  expect(missVector).toBeGreaterThanOrEqual(0);
  const seen = new WeakSet<Instr[]>();
  function findReceiverViews(ops: Instr[]) {
    if (seen.has(ops)) return;
    seen.add(ops);
    for (const [i, op] of ops.entries()) {
      if (op.op === "ref.test" && op.typeIdx === receiverType!.typeIndex) {
        const inspect = ops[i + 1],
          save = ops[i + 2];
        if (
          inspect?.op === "if" &&
          inspect.then.some((item) => item.op === "struct.get" && item.typeIdx === receiverType!.typeIndex) &&
          save?.op === "local.set"
        ) {
          receiverViews.add(save.index);
          if (inspect.else?.[0]?.op === "global.get" && inspect.else[0].index === missVector)
            initializedViews.add(save.index);
        }
      }
      walkChildren(op, findReceiverViews);
    }
  }
  findReceiverViews(region.body);
  expect(initializedViews.size).toBe(1);
  let checkedDataProbes = 0;
  const probes = new WeakSet<Instr[]>();
  function countProbes(ops: Instr[]) {
    if (probes.has(ops)) return;
    probes.add(ops);
    for (const [i, op] of ops.entries()) {
      if ((op.op === "struct.get" || op.op === "array.get") && op.typeIdx === viewType) {
        const view = ops[i - (op.op === "struct.get" ? 1 : 2)];
        const [save, check] = [ops[i + 1], ops[i + 2]];
        if (
          view?.op === "local.get" &&
          initializedViews.has(view.index) &&
          save?.op === "local.tee" &&
          (check?.op === "ref.is_null" || (check?.op === "struct.get" && check.typeIdx !== viewType))
        )
          checkedDataProbes++;
      }
      walkChildren(op, countProbes);
    }
  }
  countProbes(region.body);
  expect(checkedDataProbes).toBeGreaterThan(0);
  const late = counter(mod, "lateHit");
  const lateMiss = counter(mod, "lateMiss");
  const hit = counter(mod, "warmPair");
  const fallback = counter(mod, "slowPair");
  walkInstructionDag(region.body, (op) => {
    if (op.op !== "block" || op.blockType.kind !== "empty") return;
    const fast = op.body[0];
    if (
      fast?.op !== "block" ||
      fast.body.at(-1)?.op !== "br" ||
      (op.body[1]?.op !== "local.get" && op.body[1]?.op !== "global.get")
    )
      return;
    // Each method has one resume call. The number of type checks depends on
    // whether the program can replace a closure's bag after initialization.
    const members = op.body.filter(
      (o) =>
        o.op === "call" &&
        mod.functions[absoluteFuncIndex(mod, o.funcIdx)]?.name?.startsWith("__resume_method_region_"),
    ).length;
    if (!members) return;
    expect(fast.body.filter((o) => o.op === "ref.test").length).toBeGreaterThanOrEqual(members);
    if (members === 1) {
      fast.body.splice(-1, 0, ...late);
      op.body.splice(1, 0, ...lateMiss);
      return;
    }
    if (
      !fast.body.some(
        (o) =>
          o.op === "if" &&
          o.then.some((t) => (t.op === "struct.set" || t.op === "array.set") && t.typeIdx === viewType),
      ) ||
      fast.body.filter((o) => o.op === "ref.test").length < 2
    )
      return;
    // The local non-null proof folds the former view null test. Check the
    // exact operand of every actual view read, not the eliminated probe.
    expect(fast.body.slice(0, 2)).toMatchObject([
      { op: "i32.const", value: 0 },
      { op: "br_if", depth: 0 },
    ]);
    const views = fast.body.flatMap((item, i) =>
      item.op === "struct.get" && item.typeIdx === viewType ? [fast.body[i - 1]] : [],
    );
    expect(views.length).toBeGreaterThan(0);
    for (const view of views) expect(view?.op === "local.get" && receiverViews.has(view.index)).toBe(true);
    walkInstructionDag(fast.body, (item) => {
      if (item.op === "ref.test" || item.op === "struct.get") expect(item.typeIdx).not.toBe(receiverType.typeIndex);
    });
    // Force rejection before the parent proof can be published.
    if (forceMiss) fast.body.unshift({ op: "br", depth: 0 });
    fast.body.splice(-1, 0, ...hit);
    op.body.splice(1, 0, ...fallback);
  });
  return new WebAssembly.Module(Uint8Array.from(emitter.emitBinary(mod)));
}
it("recovers after deletion, shadowing, reinsertion and accessor conversion", async () => {
  const captured = await compileScanner();
  expect(captured.functions.some(({ name }) => name === "__lookup_known_own")).toBe(true);
  const fields = indexPhysicalTypes(captured.types).entries.find(
    ({ definition }) => definition.name === "$ReceiverFields",
  )?.definition;
  if (fields?.kind !== "struct") throw new Error("Missing private receiver fields");
  expect(fields.fields.some(({ type }) => type.kind === "ref_null")).toBe(true);
  expect(fields.fields.some(({ type }) => type.kind === "ref")).toBe(true);
  for (const force of [false, true]) {
    const mod = observe(structuredClone(captured), force);
    let baselineMiss = 0;
    for (const [i] of cases.entries()) {
      const count = run(mod, i);
      expect(count("writes")).toBe(3);
      expect(count("fastWrites")).toBe(1);
      expect(count("slowPair")).toBeGreaterThan(0);
      if (force) {
        expect(count("warmPair")).toBe(0);
        expect(count("lateHit")).toBe(0);
      } else {
        expect(count("warmPair"), cases[i]![1] || "unmodified methods").toBeGreaterThan(0);
        if (i === 0) {
          expect(count("warmPair")).toBe(2);
          expect(count("lateHit")).toBeGreaterThan(0);
        }
        if (i === 0) baselineMiss = count("lateMiss");
        if (i >= 14 && i <= 18) expect(count("lateMiss"), cases[i]![1]).toBeGreaterThan(baselineMiss);
        if (cases[i]![0] === "relink" || [1, 2, 3, 4, 5, 6, 7, 9, 10, 11, 12, 13].includes(i))
          expect(count("slowPair")).toBeGreaterThan(1);
      }
    }
  }
}, 90000);

it("forwards the same receiver view through a guarded method to one native cursor body", async () => {
  const carrier = `
methods.through = function() { var input = this.input; return this.next(); };
`;
  const mod = await compileScanner(subject.replaceAll("scan.next()", "scan.through()") + carrier);
  const original = mod.functions.find((fn) => fn.name.endsWith("js.object.try-ascii-token-region"));
  const native = mod.functions.findIndex((fn) => fn.name.endsWith("js.object.try-ascii-token-region__views"));
  if (!original || native < 0) throw new Error("Missing shared native cursor and its original ABI");
  const shared = mod.functions[native]!;
  const signature = indexPhysicalTypes(mod.types).entries[shared.typeIdx]?.definition;
  if (signature?.kind !== "func") throw new Error("Missing native cursor signature");
  const view = signature.params.at(-1);
  if (view?.kind !== "ref_null") throw new Error("Missing nullable vector parameter");
  expect(original.body.at(-2)).toEqual({ op: "ref.null", typeIdx: view.typeIdx });
  expect(original.body.at(-1)).toEqual({ op: "call", funcIdx: native });
  const receiverArgument = signature.params.length - 1;
  let choices = 0;
  walkInstructionDag(shared.body, (op) => {
    if (
      op.op === "if" &&
      op.else?.length === 1 &&
      op.else[0]?.op === "local.get" &&
      op.else[0].index === receiverArgument &&
      op.then[1]?.op === "ref.test"
    )
      choices++;
  });
  expect(choices).toBe(1);

  let forwarded = 0;
  const seen = new WeakSet<Instr[]>();
  function forceFresh(ops: Instr[]) {
    if (seen.has(ops)) return;
    seen.add(ops);
    for (const [i, op] of ops.entries()) {
      if (op.op === "call" && absoluteFuncIndex(mod, op.funcIdx) === native && ops[i - 1]?.op === "local.get") {
        forwarded++;
        ops[i - 1] = { op: "ref.null", typeIdx: view!.typeIdx };
      }
      walkChildren(op, forceFresh);
    }
  }
  for (const fn of mod.functions) forceFresh(fn.body);
  expect(forwarded).toBeGreaterThan(0);
  const fallback = new WebAssembly.Module(Uint8Array.from(emitter.emitBinary(mod)));
  for (const [i] of cases.entries()) run(fallback, i);
}, 90000);

it("keeps method scratch live across shared arms and back edges", () => {
  const blockType = { kind: "empty" } as const;
  const read: Instr = { op: "local.get", index: 1 };
  const write: Instr = { op: "local.set", index: 1 };
  const site: Instr[] = [write];
  const arm: Instr = { op: "block", blockType, body: site };
  const parent: Instr = { op: "if", blockType, then: [arm, write, read], else: [arm, read] };
  expect(deadScratch([parent], site, 1, 1)).toBe(false);
  expect(deadScratch([arm, write, read], site, 1, 1)).toBe(true);
  expect(deadScratch([{ op: "loop", blockType, body: site }], site, 1, 1)).toBe(false);
});

it("reuses authenticated methods only until a receiver or prototype mutation", async () => {
  const options = Array.from(
    { length: 10 },
    (_, i) => `
methods.check${i} = function(x){
  this.trace += this.options.version + this.options.version;
  if (this.options.locations) this.trace++;
  if (this.options.extra) this.trace++;
  return x;
};`,
  ).join("\n");
  // Only a method that something calls gets code.
  const calls = Array.from({ length: 10 }, (_, i) => `scan.check${i}(${i});`).join(" ");
  const program = subject
    .replace("function witness", options + "\nfunction witness")
    .replace("locations: false", "locations: false, extra: false")
    .replace(
      'scan.input = "   a";',
      `scan.input = "   a"; ${calls} scan.trace = 0; for(var i=0;i<3;i++){scan.next();scan.pos=0;scan.trace=0;}`,
    );
  const mod = await compileScanner(program);
  const bits = mod.globals.findIndex((g) => g.name === "checkedMethods");
  expect(bits).toBeGreaterThanOrEqual(0);

  const reuse = counter(mod, "reuse");
  for (const fn of mod.functions)
    walkInstructionDag(fn.body, (op) => {
      if (op.op !== "if" || !op.else) return;
      if (op.else.some((item) => item.op === "if" && item.then.some((w) => w.op === "global.set" && w.index === bits)))
        op.then.unshift(...reuse);
    });
  const wasm = new WebAssembly.Module(Uint8Array.from(emitter.emitBinary(mod)));
  for (const [i] of cases.entries()) expect(run(wasm, i)("reuse"), cases[i]![1]).toBeGreaterThan(0);
}, 90000);
