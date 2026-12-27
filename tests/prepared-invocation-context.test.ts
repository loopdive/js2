// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { liftInvocationContext } from "../src/backend/wasmgc/program/invocation-context.js";
import { buildStandardTryTable } from "../src/wasm/physical/exception-control.js";
import type { ValType } from "../src/ir/types.js";
import { COMPARABLE_OBJECT, type NeutralInstr } from "../src/wasm/model/neutral-instructions.js";

import { compile, requiredPreparedEmission } from "../src/test262/test262-prepared-entry.js";
import { emitGc, type NeutralModule, neutralModule } from "./helpers/neutral-programs.js";
import { runnerOptions, yieldToRpc } from "./helpers/prepared-node-agreement.js";

const i32: ValType = { kind: "i32" },
  any: ValType = { kind: "anyref" };
function example(partial = false) {
  const m = neutralModule();
  m.types.push(
    { kind: "func", params: [i32], results: [i32] },
    { kind: "func", params: [], results: [i32] },
    { kind: "array", name: "extras", element: any, mutable: true },
  );
  m.globals.push(
    { name: "receiver", type: any, mutable: true, init: [{ op: "object.null", type: COMPARABLE_OBJECT }] },
    { name: "argc", type: i32, mutable: true, init: [{ op: "i32.const", value: -1 }] },
    { name: "extras", type: { kind: "ref_null", typeIdx: 2 }, mutable: true, init: [{ op: "object.null", type: 2 }] },
  );
  m.invocationContext = { globals: [0, 1, 2], constructRecord: [], adapters: [2] };
  m.types.push({ kind: "func", params: [], results: [] });
  m.tags.push({ name: "private", typeIdx: 3 });
  const fields = partial ? [0] : [0, 1, 2];
  const saved = fields.flatMap((f): NeutralInstr[] => [
    { op: "global.get", index: f },
    { op: "local.set", index: f + 1 },
  ]);
  const restore = () =>
    fields.flatMap((f): NeutralInstr[] => [
      { op: "local.get", index: f + 1 },
      { op: "global.set", index: f },
    ]);
  m.functions.push(
    {
      name: "read",
      typeIdx: 0,
      exported: false,
      locals: [],
      body: [
        { op: "global.get", index: 0 },
        { op: "object.is_null" },
        {
          op: "if",
          blockType: { kind: "val", type: i32 },
          then: [{ op: "i32.const", value: 0 }],
          else: [{ op: "global.get", index: 0 }, { op: "object.as", type: -20 }, { op: "integer.unbox" }],
        },
        { op: "local.get", index: 0 },
        { op: "i32.add" },
      ],
    },
    {
      name: "dispatch",
      typeIdx: 1,
      exported: false,
      locals: [],
      body: [
        { op: "i32.const", value: 7 },
        { op: "function.value", function: 0 },
        { op: "function.call", type: 0 },
      ],
    },
    {
      name: "scope",
      typeIdx: 0,
      exported: true,
      locals: [
        { name: "wasThis", type: any },
        { name: "wasArgc", type: i32 },
        { name: "wasExtras", type: { kind: "ref_null", typeIdx: 2 } },
        { name: "result", type: i32 },
      ],
      body: [
        ...saved,
        buildStandardTryTable(
          { kind: "empty" },
          [
            { op: "local.get", index: 0 },
            { op: "integer.box" },
            { op: "global.set", index: 0 },
            { op: "call", funcIdx: 1 },
            { op: "local.set", index: 4, nativeInvocationResult: true },
          ],
          [{ kind: "catch", tagIdx: 0, body: [...restore(), { op: "throw", tagIdx: 0 }] }],
        ),
        ...restore(),
        { op: "local.get", index: 4 },
      ],
    },
    { name: "unrelated", typeIdx: 0, exported: false, locals: [], body: [{ op: "local.get", index: 0 }] },
  );
  m.declaredFuncRefs.push(0);
  m.exports.push(
    { name: "scope", desc: { kind: "func", index: 2 } },
    { name: "read", desc: { kind: "func", index: 3 } },
    { name: "alias", desc: { kind: "func", index: 3 } },
  );
  return m;
}
function execute(m: NeutralModule) {
  const exp = new WebAssembly.Instance(new WebAssembly.Module(emitGc(m))).exports;
  const scope = exp.scope as (x: number) => number,
    read = exp.read as (x: number) => number;
  expect(exp.alias).toBe(read);
  return [read(4), scope(20), read(4), scope(-3)];
}
it("threads the receiver through a call of a function value, retaining scalar entry and alias identity", () => {
  const base = example();
  const changed = liftInvocationContext(base);
  expect(changed).not.toBe(base);
  expect(execute(base)).toEqual([4, 27, 4, 4]);
  expect(execute(changed)).toEqual(execute(base));
  const readType = changed.types[changed.functions[0]!.typeIdx];
  expect(readType).toMatchObject({ params: [i32, any] });
  expect(changed.types[changed.functions[3]!.typeIdx]).toMatchObject({ params: [i32] });
  expect(base.types[0]).toMatchObject({ params: [i32] });
});
it("saves and restores nothing where no function reads the context", () => {
  const base = example();
  base.functions[0]!.body = [{ op: "local.get", index: 0 }];
  const changed = liftInvocationContext(base);
  const scope = JSON.stringify(changed.functions[2]!.body);
  expect(JSON.stringify(base.functions[2]!.body)).toMatch(/try_table.*global\.set/);
  expect(scope).not.toMatch(/try|global/);
  expect(changed.types[changed.functions[0]!.typeIdx]).toMatchObject({ params: [i32] });
  expect(execute(base)).toEqual([4, 7, 4, 7]);
  expect(execute(changed)).toEqual(execute(base));
});
it("gives an export that reads the context its start values, also where all of it is passed", () => {
  for (const fields of [[], [0, 2]]) {
    const m = example();
    m.functions[0]!.body = [{ op: "local.get", index: 0 }];
    m.functions[3]!.body = [
      ...fields.flatMap((index): NeutralInstr[] => [{ op: "global.get", index }, { op: "drop" }]),
      { op: "global.get", index: 1 },
    ];
    const changed = liftInvocationContext(m);
    expect(JSON.stringify(changed.functions[2]!.body)).not.toMatch(/try|global/);
    expect(execute(m)).toEqual([-1, 7, -1, 7]);
    expect(execute(changed)).toEqual(execute(m));
  }
});
it("keeps an unscoped publication visible to the next sibling call", () => {
  const base = example();
  base.types.push({ kind: "func", params: [i32], results: [] });
  base.functions.push({
    name: "publish",
    typeIdx: 4,
    exported: false,
    locals: [],
    body: [
      { op: "local.get", index: 0 },
      { op: "global.set", index: 1 },
    ],
  });
  base.functions[1]!.body.unshift({ op: "i32.const", value: 13 }, { op: "call", funcIdx: 4 });
  base.functions[1]!.body[2] = { op: "global.get", index: 1 };
  const changed = liftInvocationContext(base);
  expect(changed).not.toBe(base);
  expect(execute(base)).toEqual([4, 33, 4, 10]);
  expect(execute(changed)).toEqual(execute(base));
  expect(changed.functions[4]!.body).toEqual(base.functions[4]!.body);
});
/** `scope` publishes a count of its argument for a direct call of a reader, with `between` in front of the call. */
function publishing(between: NeutralInstr[]): NeutralModule {
  const m = example();
  m.types.push({ kind: "func", params: [i32], results: [] });
  m.functions.push({
    name: "publish",
    typeIdx: 4,
    exported: false,
    locals: [],
    body: [
      { op: "local.get", index: 0 },
      { op: "global.set", index: 1 },
      { op: "object.null", type: 2 },
      { op: "global.set", index: 2 },
    ],
  });
  m.invocationContext = { ...m.invocationContext!, publishers: [4] };
  m.functions[0]!.body = [{ op: "global.get", index: 1 }, { op: "local.get", index: 0 }, { op: "i32.add" }];
  m.functions[1]!.body = [
    { op: "i32.const", value: 13 },
    { op: "call", funcIdx: 4 },
    { op: "i32.const", value: 7 },
    ...between,
    { op: "call", funcIdx: 0 },
  ];
  return m;
}
const contextWrites = (m: NeutralModule) =>
  m.functions.flatMap((fn) => fn.body.filter((op) => op.op === "global.set" && op.index > 0)).length;
it("passes what a direct call publishes as operands, also with arithmetic in front of the call", () => {
  const base = publishing([{ op: "i32.const", value: 2 }, { op: "i32.mul" }]);
  const changed = liftInvocationContext(base);
  expect(changed).not.toBe(base);
  expect(execute(base)).toEqual([4, 27, 4, 27]);
  expect(execute(changed)).toEqual(execute(base));
  expect(contextWrites(changed)).toBe(0);
  expect(changed.types[changed.functions[0]!.typeIdx]).toMatchObject({ params: [i32, i32] });
});
it("keeps the count in its global where something unknown stands between a publication and its call", () => {
  const base = publishing([{ op: "local.set", index: 0 }, { op: "unreachable" }]);
  base.functions[1]!.locals.push({ name: "seven", type: i32 });
  expect(contextWrites(liftInvocationContext(base))).toBeGreaterThan(0);
});
it("keeps the count in its global where one instruction is a published call and another one", () => {
  const base = publishing([]);
  const { body } = base.functions[1]!;
  body.push({ op: "drop" }, { op: "i32.const", value: 7 }, body.at(-1)!);
  expect(contextWrites(liftInvocationContext(base))).toBeGreaterThan(0);
  expect(execute(liftInvocationContext(base))).toEqual(execute(base));
});
it("keeps a ref.test false whose target the extended closure signature would equal", () => {
  const base = example();
  base.types.push({ kind: "func", params: [i32, any], results: [i32] });
  // Adds 100 to the argument where the closure of one parameter passes for one of two.
  base.functions[1]!.body.splice(
    1,
    0,
    { op: "function.value", function: 0 },
    { op: "object.is", type: 4 },
    { op: "i32.const", value: 100 },
    { op: "i32.mul" },
    { op: "i32.add" },
  );
  const changed = liftInvocationContext(base);
  expect(changed).not.toBe(base);
  expect(changed.types[4]).toMatchObject({ params: [i32, any, any] });
  expect(execute(base)).toEqual([4, 27, 4, 4]);
  expect(execute(changed)).toEqual(execute(base));
});
it("passes a default to a closure that got the receiver only to keep its signature distinct", () => {
  const base = example();
  base.types.push({ kind: "func", params: [i32, any], results: [i32] });
  base.functions.push(
    {
      name: "wide",
      typeIdx: 4,
      exported: false,
      locals: [],
      body: [{ op: "local.get", index: 0 }, { op: "local.get", index: 1 }, { op: "object.is_null" }, { op: "i32.add" }],
    },
    {
      name: "callWide",
      typeIdx: 0,
      exported: true,
      locals: [],
      body: [
        { op: "local.get", index: 0 },
        { op: "object.null", type: COMPARABLE_OBJECT },
        { op: "function.value", function: 4 },
        { op: "function.call", type: 4 },
      ],
    },
  );
  base.declaredFuncRefs.push(4);
  base.exports.push({ name: "wide", desc: { kind: "func", index: 5 } });
  const changed = liftInvocationContext(base);
  const wide = (m: NeutralModule) =>
    (new WebAssembly.Instance(new WebAssembly.Module(emitGc(m))).exports.wide as (x: number) => number)(6);
  expect(changed.types[changed.functions[4]!.typeIdx]).toMatchObject({ params: [i32, any, any] });
  // Its caller does not need the receiver itself.
  expect(changed.types[changed.functions[5]!.typeIdx]).toMatchObject({ params: [i32] });
  expect([wide(base), wide(changed)]).toEqual([7, 7]);
  expect(execute(changed)).toEqual(execute(base));
});
it("leaves the module alone where the signature to keep distinct is an exception tag's", () => {
  const base = example();
  base.types.push({ kind: "func", params: [i32, any], results: [] });
  base.types[0] = { kind: "func", params: [i32], results: [] };
  base.types[1] = { kind: "func", params: [], results: [] };
  base.functions = [
    {
      name: "read",
      typeIdx: 0,
      exported: false,
      locals: [],
      body: [{ op: "global.get", index: 0 }, { op: "drop" }],
    },
  ];
  base.invocationContext = { globals: [0, 1, 2], constructRecord: [], adapters: [] };
  base.exports = [];
  base.tags[0]!.typeIdx = 4;
  expect(liftInvocationContext(base)).toBe(base);
});

/** (#8782) `dispatch` records a constructor in the globals 3 and 4 and throws; `scope` clears them on its way out. */
function constructScope(constructRecord: readonly number[]) {
  const m = example();
  const eq: ValType = { kind: "eqref" };
  for (const name of ["target", "callee"])
    m.globals.push({ name, type: eq, mutable: true, init: [{ op: "object.null", type: COMPARABLE_OBJECT }] });
  const read = m.functions[1]!.body;
  m.functions[1]!.body = [
    ...[3, 4].flatMap((index): NeutralInstr[] => [
      { op: "i32.const", value: 1 },
      { op: "integer.box" },
      { op: "global.set", index },
    ]),
    ...read.slice(0, -1).map((op): NeutralInstr => (op.op === "function.value" ? { op: "call", funcIdx: 0 } : op)),
    { op: "drop" },
    { op: "throw", tagIdx: 0 },
  ];
  const guard = m.functions[2]!.body.find((op) => op.op === "block")!;
  if (guard.op !== "block") throw new Error("the adapter's boundary is a block");
  guard.body.splice(
    -2,
    0,
    ...[3, 4].flatMap((index): NeutralInstr[] => [
      { op: "object.null", type: COMPARABLE_OBJECT },
      { op: "global.set", index },
    ]),
  );
  m.functions[3]!.body = [3, 4].flatMap((index, i): NeutralInstr[] => [
    { op: "global.get", index },
    { op: "object.is_null" },
    ...(i ? [{ op: "i32.add" } as const] : []),
  ]);
  m.invocationContext = { ...m.invocationContext!, constructRecord };
  return m;
}
it("lifts an adapter that clears the construct record on a throw, and keeps that clearing", () => {
  const cleared = (m: NeutralModule) => {
    const { scope, read } = new WebAssembly.Instance(new WebAssembly.Module(emitGc(m))).exports as Record<
      string,
      (x: number) => number
    >;
    expect(() => scope!(20)).toThrow(WebAssembly.Exception);
    return read!(0);
  };
  const base = constructScope([3, 4]);
  const changed = liftInvocationContext(base);
  expect(changed.types[changed.functions[0]!.typeIdx]).toMatchObject({ params: [i32, any] });
  expect([cleared(base), cleared(changed)]).toEqual([2, 2]);
  const unread = constructScope([3, 4]);
  unread.functions[0]!.body = [{ op: "local.get", index: 0 }];
  const lifted = liftInvocationContext(unread);
  expect(lifted).not.toBe(unread);
  expect([cleared(unread), cleared(lifted)]).toEqual([2, 2]);
});
it("leaves an adapter alone whose throw clears globals that the runtime did not state", () => {
  for (const base of [constructScope([]), constructScope([4, 3])]) expect(liftInvocationContext(base)).toBe(base);
});

function argumentScope(observe: boolean) {
  const m = example();
  m.invocationContext = { globals: [0, 1, 2], constructRecord: [], adapters: [2], argumentHelpers: [4] };
  m.functions[4] = {
    name: "consume",
    typeIdx: 1,
    exported: false,
    locals: [],
    body: [
      { op: "global.get", index: 1 },
      { op: "global.get", index: 2 },
      { op: "object.is_null" },
      { op: "drop" },
      { op: "i32.const", value: -1 },
      { op: "global.set", index: 1 },
      { op: "object.null", type: 2 },
      { op: "global.set", index: 2 },
    ],
  };
  m.functions[0]!.body = [
    { op: "call", funcIdx: 4 },
    { op: "global.get", index: 1 },
    { op: "i32.sub" },
    { op: "global.get", index: 2 },
    { op: "object.is_null" },
    { op: "i32.add" },
  ];
  m.exports = m.exports.slice(0, 1);
  m.functions[1]!.body = [{ op: "i32.const", value: 0 }];
  const saved = () =>
    [0, 1, 2].flatMap((f): NeutralInstr[] => [
      { op: "global.get", index: f },
      { op: "local.set", index: f + 1 },
    ]);
  const restore = () =>
    [0, 1, 2].flatMap((f): NeutralInstr[] => [
      { op: "local.get", index: f + 1 },
      { op: "global.set", index: f },
    ]);
  const protectedBody: NeutralInstr[] = [
    { op: "local.get", index: 0 },
    { op: "global.set", index: 1 },
    { op: "i32.const", value: 0 },
    { op: "sequence.new_default", type: 2 },
    { op: "global.set", index: 2 },
    { op: "i32.const", value: 0 },
    { op: "function.value", function: 0 },
    { op: "function.call", type: 0 },
  ];
  if (observe) protectedBody.push({ op: "global.get", index: 1 }, { op: "i32.add" });
  m.functions[2]!.locals = [
    { name: "wasThis", type: any },
    { name: "wasArgc", type: i32 },
    { name: "wasExtras", type: { kind: "ref_null", typeIdx: 2 } },
    { name: "result", type: i32 },
  ];
  m.functions[2]!.body = [
    ...saved(),
    buildStandardTryTable(
      { kind: "empty" },
      [...protectedBody, { op: "local.set", index: 4, nativeInvocationResult: true }],
      [{ kind: "catch", tagIdx: 0, body: [...restore(), { op: "throw", tagIdx: 0 }] }],
    ),
    ...restore(),
    { op: "local.get", index: 4 },
  ];
  return m;
}
function scope(m: NeutralModule) {
  return new WebAssembly.Instance(new WebAssembly.Module(emitGc(m))).exports.scope as (arg: number) => number;
}
it("consumes the incoming count and vector locally when every caller leaves the private frame", () => {
  const m = argumentScope(false),
    changed = liftInvocationContext(m);
  expect(changed).not.toBe(m);
  expect(scope(m)(13)).toBe(15);
  expect(scope(changed)(13)).toBe(15);
  expect(JSON.stringify(changed.functions[2]!.body)).not.toContain("try_table");
});
it("retains observable redelivery of the callee's consumed marker to a dispatcher", () => {
  const m = argumentScope(true),
    changed = liftInvocationContext(m);
  expect(changed).not.toBe(m);
  expect(scope(m)(13)).toBe(14);
  expect(scope(changed)(13)).toBe(14);
  expect(JSON.stringify(changed.functions[2]!.body)).toContain("try_table");
});
it("preserves the canonical recursive type of an exported scalar function", () => {
  const m = example();
  const [closure, dispatch, ...rest] = m.types;
  m.types = [{ kind: "rec", types: [closure!, dispatch!] }, ...rest];
  expect(liftInvocationContext(m)).toBe(m);
});

it("restores the receiver and arguments after a nested call throws its original object", async () => {
  await yieldToRpc();
  const program = `var token={n:19}, a={n:11}, b={n:29};
    function inner(){if(this!==b || arguments.length!==2)throw 55; throw token}
    function outer(){var seen=false;try{inner.call(b,1,2)}catch(e){seen=e===token}
      return seen && this===a && arguments.length===3}
    if(!outer.call(a,1,2,3))throw 92;`;
  const result = await compile(program, { ...runnerOptions(), emitWat: true }, undefined, "refuse");
  expect(result.errors.filter((e) => e.severity !== "warning")).toEqual([]);
  expect(requiredPreparedEmission(result)).toBeDefined();
  expect(result.wat).toContain("__context_");
  const mod = new WebAssembly.Module(result.binary);
  expect(WebAssembly.Module.imports(mod)).toEqual([]);
  const exports = new WebAssembly.Instance(mod).exports;
  expect(() => (exports.__module_init as () => void)()).not.toThrow();
});

it("keeps a native dispatch scope that also restores another ambient resource", () => {
  const m = argumentScope(false);
  m.globals.push({ name: "callee", type: any, mutable: true, init: [{ op: "object.null", type: COMPARABLE_OBJECT }] });
  m.functions[2]!.body.unshift({ op: "global.get", index: 3 }, { op: "drop" });
  expect(liftInvocationContext(m)).toBe(m);
});

it("retains a scope that translates a caught exception to another tag", () => {
  const m = argumentScope(false);
  m.tags.push({ name: "different", typeIdx: 3 });
  const outer = m.functions[2]!.body.find((i) => i.op === "block");
  if (outer?.op !== "block") throw new Error("expected exception boundary");
  const rethrow = outer.body.find((i) => i.op === "throw");
  if (rethrow?.op !== "throw") throw new Error("expected forwarded exception");
  rethrow.tagIdx = 1;
  expect(liftInvocationContext(m)).toBe(m);
});

it("keeps a prologue that prepares a local read by the invocation expression", () => {
  const m = example(),
    fn = m.functions[2]!;
  fn.locals.push({ name: "forwarded", type: i32 });
  fn.body.unshift({ op: "local.get", index: 0 }, { op: "local.set", index: 5 });
  const outer = fn.body.find((op) => op.op === "block");
  const inner = outer?.op === "block" && outer.body[0];
  const guard = inner && inner.op === "block" && inner.body[0];
  if (!guard || guard.op !== "try_table") throw new Error("expected invocation guard");
  guard.body[0] = { op: "local.get", index: 5 };
  expect(scope(m)(20)).toBe(27);
  expect(liftInvocationContext(m)).toBe(m);
});

it("consumes a write-only argument vector without allocating an incoming parameter", () => {
  const m = argumentScope(false);
  m.functions[4]!.body.splice(1, 3);
  m.functions[0]!.body = [{ op: "call", funcIdx: 4 }];
  const changed = liftInvocationContext(m);
  expect(changed).not.toBe(m);
  expect(scope(m)(20)).toBe(20);
  expect(scope(changed)(20)).toBe(20);
});

it("preserves a partial adapter's observable argument-count publication", () => {
  const m = example(true);
  m.exports[1]!.desc = { kind: "func", index: 0 };
  m.exports[2]!.desc = { kind: "func", index: 0 };
  const fn = m.functions[2]!,
    outer = fn.body.find((op) => op.op === "block");
  const inner = outer?.op === "block" && outer.body[0];
  const guard = inner && inner.op === "block" && inner.body[0];
  if (!guard || guard.op !== "try_table") throw new Error("expected invocation guard");
  guard.body.unshift({ op: "local.get", index: 0 }, { op: "global.set", index: 1 });
  m.functions[0]!.body = [{ op: "global.get", index: 1 }];
  expect(execute(m)).toEqual([-1, 20, 20, -3]);
  expect(liftInvocationContext(m)).toBe(m);
});

it("gives a public reader the start value after a trapping invocation", () => {
  const m = example();
  m.exports[1]!.desc = { kind: "func", index: 0 };
  m.functions[1]!.body = [{ op: "unreachable" }];
  const run = (mod: NeutralModule) => {
    const exp = new WebAssembly.Instance(new WebAssembly.Module(emitGc(mod))).exports;
    expect(() => (exp.scope as (arg: number) => number)(20)).toThrow(WebAssembly.RuntimeError);
    return (exp.read as (arg: number) => number)(0);
  };
  // A trap restores nothing, so the ambient context outlives the call. An argument does not.
  expect(run(m)).toBe(20);
  expect(run(liftInvocationContext(m))).toBe(0);
});

it("wraps an exported address-taken sibling with its original scalar type and alias", () => {
  const m = example();
  m.declaredFuncRefs.push(3);
  const changed = liftInvocationContext(m);
  expect(changed.exports[1]!.desc).toEqual({ kind: "func", index: 4 });
  expect(changed.exports[2]!.desc).toEqual(changed.exports[1]!.desc);
  expect(changed.types[changed.functions[4]!.typeIdx]).toMatchObject({ params: [i32], results: [i32] });
  expect(execute(changed)).toEqual(execute(m));
});
