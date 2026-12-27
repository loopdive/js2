// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import assert from "node:assert/strict";
import { it } from "vitest";
import { outlineFailureArms } from "../src/backend/wasmgc/program/cold-branches.js";
import { outlineTypeErrorThrows } from "../src/backend/wasmgc/program/type-error-throws.js";
import { emitBinaryWithSourceMap } from "../src/emit/binary.js";
import { walkInstructionDag } from "../src/wasm/model/instruction-walk.js";
import type { NeutralInstr, PlainInstr } from "../src/wasm/model/neutral-instructions.js";
import { SOURCE_POS } from "../src/wasm/model/instructions.js";
import { packModule } from "../src/wasm/physical/packed-code.js";
import { toGcModule } from "../src/wasm/physical/packed-gc-form.js";
import { declines, emitGc, type NeutralModule, neutralModule, onColumns } from "./helpers/neutral-programs.js";

const any = { kind: "anyref" } as const;
const i32 = { kind: "i32" } as const;
const empty = { kind: "empty" } as const;
const value = { kind: "val", type: any } as const;
const get = (index: number): PlainInstr => ({ op: "local.get", index });
const n = (value: number): PlainInstr => ({ op: "i32.const", value });
const global = (index: number): PlainInstr => ({ op: "global.get", index });
const call = (funcIdx: number): PlainInstr => ({ op: "call", funcIdx });

function fixture() {
  const m = neutralModule();
  m.types.push(
    {
      kind: "rec",
      types: [
        { kind: "func", params: [any], results: [i32] },
        { kind: "func", params: [i32], results: [i32] },
      ],
    },
    { kind: "func", params: [i32], results: [] },
    { kind: "func", params: [any, i32, any], results: [any] },
  );
  m.tags.push({ name: "failure", typeIdx: 2 });
  for (const [i, v] of [0, 3, 41, 42].entries())
    m.globals.push({ name: "g" + i, type: i32, mutable: i < 2, init: [n(v)] });
  m.functions.push(
    {
      name: "touch",
      typeIdx: 0,
      exported: false,
      locals: [],
      body: [
        global(0),
        n(1),
        { op: "i32.add" },
        { op: "global.set", index: 0 },
        n(99),
        { op: "global.set", index: 1 },
        get(0),
        { op: "object.is_null" },
      ],
    },
    { name: "diagnostic", typeIdx: 1, exported: false, locals: [], body: [get(0)] },
  );
  m.exports.push(
    { name: "failure", desc: { kind: "tag", index: 0 } },
    { name: "touches", desc: { kind: "global", index: 0 } },
  );
  // Both control-flow edges own the same physical child buffer.
  const never: NeutralInstr[] = [n(17), call(1), { op: "throw", tagIdx: 0 }];
  const fail = (index: number): NeutralInstr => ({
    op: "if",
    blockType: empty,
    then: [global(index), call(1), { op: "throw", tagIdx: 0 }],
  });
  const arms: NeutralInstr[][] = [];
  for (const index of [2, 3]) {
    const arm: NeutralInstr[] = [get(0), call(0), fail(index), get(2), { op: "object.is_null" }, fail(1)];
    for (let i = 0; i < 7; i++) arm.push(n(0), { op: "if", blockType: empty, then: never });
    arm.push(get(2), { op: "local.set", index: 3 }, get(3));
    arms.push(arm);
    const name = "entry" + index;
    m.functions.push({
      name,
      typeIdx: 3,
      locals: [{ name: "spill", type: any }],
      exported: true,
      body: [get(1), { op: "if", blockType: value, then: [get(0)], else: arm }],
    });
    m.exports.push({ name, desc: { kind: "func", index } });
  }
  return { m, arms };
}

function invoke(m: NeutralModule) {
  const bytes = Uint8Array.from(emitGc(m));
  const module = new WebAssembly.Module(bytes);
  const x = new WebAssembly.Instance(module).exports as unknown as {
    entry2: (a: unknown, hot: number, b: unknown) => unknown;
    entry3: (a: unknown, hot: number, b: unknown) => unknown;
    touches: WebAssembly.Global;
    failure: unknown;
  };
  const a = {},
    b = {};
  assert.equal(x.entry2(a, 1, null), a);
  assert.equal(x.touches.value, 0);
  const trapped = (fn: () => unknown, expected: number) =>
    assert.throws(fn, (err: unknown) => {
      const exception = err as { is(tag: unknown): boolean; getArg(tag: unknown, n: number): unknown };
      return exception.is(x.failure) && exception.getArg(x.failure, 0) === expected;
    });
  trapped(() => x.entry2(a, 0, null), 99); // Read the mutable global after the call.
  trapped(() => x.entry2(null, 0, b), 41);
  trapped(() => x.entry3(null, 0, b), 42);
  assert.equal(x.entry3(a, 0, b), b);
  assert.equal(x.touches.value, 4);
}

it("shares two matching arms after a recursive type group and preserves each call's effects and tag payload", () => {
  const { m } = fixture();
  const original = structuredClone(m);
  const out = onColumns(outlineFailureArms, m);
  assert.deepEqual(m, original);
  assert.equal(out.functions.length, 5);
  assert.equal(out.functions[4]!.typeIdx, 4); // The first new signature follows four physical types in three records.
  for (const index of [2, 3]) {
    const branch = out.functions[index]!.body[1]!;
    assert(branch.op === "if");
    assert.deepEqual(branch.then, [get(0)]);
    assert.deepEqual(branch.else?.at(-1), call(4));
  }
  invoke(m);
  invoke(out);
});

it("passes each caller's distinct diagnostic site to the shared throw", () => {
  const { m, arms } = fixture();
  for (const [i, arm] of arms.entries()) {
    const fail = arm[2]!;
    assert(fail.op === "if");
    fail.then[0] = n(41 + i);
  }
  const out = onColumns(outlineFailureArms, m);
  assert.equal(out.functions.length, 5);
  invoke(m);
  invoke(out);
});

it("retains a private-looking spill when a shared child buffer reads the same local after the arm", () => {
  const { m } = fixture();
  const alias: NeutralInstr[] = [get(3)];
  for (const fn of m.functions.slice(2))
    fn.body.push({ op: "drop" }, get(1), { op: "if", blockType: value, then: alias, else: alias });
  assert(WebAssembly.validate(Uint8Array.from(emitGc(m))));
  assert.equal(onColumns(outlineFailureArms, m).functions.length, 4);
});

it("keeps typed spills, unmatched reloads, unsupported effects and escaping returns in both callers", () => {
  const variants: Record<string, (arm: NeutralInstr[], m: NeutralModule) => void> = {
    typed(arm, m) {
      for (const fn of m.functions.slice(2)) fn.locals[0]!.type = i32;
      arm.splice(-3, 3, n(0), { op: "local.set", index: 3 }, get(3), { op: "if", blockType: empty, then: [] }, get(2));
    },
    mismatched(arm) {
      arm[arm.length - 1] = get(2);
    },
    scalarInput(arm) {
      arm.splice(0, 2, get(1), call(1));
    },
    effect(arm) {
      arm.splice(3, 0, n(7), { op: "global.set", index: 0 });
    },
    escape(arm) {
      arm.splice(3, 0, get(0), { op: "return" });
    },
  };
  for (const [name, change] of Object.entries(variants)) {
    const { m, arms } = fixture();
    for (const arm of arms) change(arm, m);
    assert(WebAssembly.validate(Uint8Array.from(emitGc(m))), name);
    assert.equal(onColumns(outlineFailureArms, m).functions.length, 4, name);
  }
});

it("shares arms of different places, whose calls keep the place of what they replace", () => {
  for (const target of ["throw", "reload"]) {
    const { m, arms } = fixture();
    for (const [i, arm] of arms.entries()) {
      const first = arm[2]!;
      assert(first.op === "if");
      const marked = target === "throw" ? first.then.at(-1)! : arm.at(-1)!;
      assert(marked.op === "throw" || marked.op === "local.get");
      marked[SOURCE_POS] = { file: "input.js", line: 101 + i * 10, column: 1 };
    }
    const lines = (module: NeutralModule) =>
      emitBinaryWithSourceMap(toGcModule(packModule(module, true, "neutral"))).sourceMapEntries.flatMap(
        ({ sourcePos }) => (sourcePos ? [sourcePos.line] : []),
      );
    assert.deepEqual(lines(m), [101, 111]);
    const out = onColumns(outlineFailureArms, m);
    assert.equal(out.functions.length, m.functions.length + 1);
    assert.deepEqual(lines(out), [101, 111]);
  }
});

it("leaves a singleton byte identical", () => {
  const { m } = fixture();
  m.functions.pop();
  m.exports.pop();
  const before = emitGc(m);
  assert.deepEqual(emitGc(onColumns(outlineFailureArms, m)), before);
});

it("does not redirect a module with imports", () => {
  const open = fixture().m;
  open.imports.push({ module: "env", name: "memory", desc: { kind: "memory", min: 1 } });
  assert(declines(outlineFailureArms, open));
});

it("handles deep surrounding control flow without exhausting the JavaScript stack", () => {
  const { m } = fixture();
  // Deeper code does not get here: the steps before run out of stack at a switch with 1,400 cases.
  for (const fn of m.functions.slice(2))
    for (let i = 0; i < 1_300; i++) fn.body = [{ op: "block", blockType: value, body: fn.body }];
  assert.doesNotThrow(() => onColumns(outlineFailureArms, m));
});

it("keeps throws from both outlined arms inside the callers' try_table handlers", () => {
  const { m } = fixture();
  for (const fn of m.functions.slice(2)) {
    fn.body = [
      {
        op: "block",
        blockType: { kind: "val", type: i32 },
        body: [
          { op: "try_table", blockType: value, catches: [{ kind: "catch", tagIdx: 0, depth: 0 }], body: fn.body },
          { op: "return" },
        ],
      },
      { op: "drop" },
      get(2),
    ];
  }
  const out = onColumns(outlineFailureArms, m);
  assert.equal(out.functions.length, 5);
  for (const mod of [m, out]) {
    const binary = Uint8Array.from(emitGc(mod));
    const x = new WebAssembly.Instance(new WebAssembly.Module(binary)).exports;
    for (const name of ["entry2", "entry3"]) {
      const entry = x[name] as (a: unknown, hot: number, b: unknown) => unknown;
      const fallback = {};
      assert.equal(entry(null, 0, fallback), fallback);
      assert.equal(entry(null, 1, fallback), null);
    }
  }
});

it("counts only surviving uses when two outer arms subsume matching inner candidates", () => {
  for (const standalone of [false, true]) {
    const { m, arms } = fixture();
    // The inner arm has two apparent uses, or three with one independent caller.
    if (standalone) m.functions.push({ ...structuredClone(m.functions[2]!), name: "independent", exported: false });
    for (const [i, inner] of arms.entries()) {
      const outer = m.functions[i + 2]!.body[1]!;
      assert(outer.op === "if");
      outer.else = [get(0), call(0), { op: "if", blockType: value, then: [get(0)], else: inner }];
    }
    const target = m.functions.length;
    const out = onColumns(outlineFailureArms, m);
    assert(WebAssembly.validate(Uint8Array.from(emitGc(out))));
    // Only the two outer calls survive. The inner helper would have zero or one.
    assert.equal(out.functions.length, target + 1);
    for (const fn of out.functions.slice(2, 4)) {
      const branch = fn.body[1]!;
      assert(branch.op === "if");
      assert.deepEqual(branch.else?.at(-1), call(target));
    }
    if (standalone) assert.deepEqual(out.functions[4]!.body, m.functions[4]!.body);
  }
});

function throwFixture() {
  const m = neutralModule();
  const number = { kind: "val", type: i32 } as const;
  m.types.push(
    { kind: "func", params: [i32], results: [i32] },
    { kind: "func", params: [], results: [i32] },
    { kind: "func", params: [i32], results: [] },
  );
  m.tags.push({ name: "expected", typeIdx: 2 }, { name: "otherTag", typeIdx: 2 });
  m.globals.push(...[0, 7, 9].map((value, i) => ({ name: "g" + i, type: i32, mutable: i === 0, init: [n(value)] })));
  m.exports.push({ name: "log", desc: { kind: "global", index: 0 } });
  const trace = (value: number): NeutralInstr[] => [
    global(0),
    n(10),
    { op: "i32.mul" },
    n(value),
    { op: "i32.add" },
    { op: "global.set", index: 0 },
  ];
  const fn = (name: string, typeIdx: number, body: NeutralInstr[]) => ({
    name,
    typeIdx,
    body,
    locals: [],
    exported: false,
  });
  m.functions.push(fn("constructor", 0, [...trace(3), get(0)]), fn("effectfulMessage", 1, [...trace(2), n(41)]));
  for (const [prefix, operand] of [
    ["scalarSelect", [global(1), global(2), get(0), { op: "select" }]],
    ["conditional", [get(0), { op: "if", blockType: number, then: [global(1)], else: [global(2)] }]],
    ["fixed", [global(1)]],
    ["effect", [call(1)]],
  ] as const satisfies readonly [string, NeutralInstr[]][]) {
    for (let i = 0; i < 28; i++) {
      const name = prefix + i;
      const body: NeutralInstr[] = [
        ...trace(1),
        {
          op: "block",
          blockType: number,
          body: [
            {
              op: "try_table",
              blockType: number,
              catches: [{ kind: "catch", tagIdx: 0, depth: 0 }],
              body: [...operand, call(0), { op: "throw", tagIdx: 0 }],
            },
          ],
        },
        n(i),
        { op: "i32.add" },
      ];
      m.exports.push({ name, desc: { kind: "func", index: m.functions.length } });
      m.functions.push(fn(name, 0, body));
    }
  }
  const arm = (message: number): NeutralInstr[] => [global(message), call(0), { op: "throw", tagIdx: 0 }, call(1)];
  for (let i = 0; i < 6; i++) {
    const name = "paired" + i;
    m.exports.push({ name, desc: { kind: "func", index: m.functions.length } });
    m.functions.push(
      fn(name, 0, [
        {
          op: "block",
          blockType: number,
          body: [
            {
              op: "try_table",
              blockType: number,
              catches: [{ kind: "catch", tagIdx: 0, depth: 0 }],
              body: [...trace(4), get(0), { op: "if", blockType: number, then: arm(1), else: arm(2) }],
            },
          ],
        },
      ]),
    );
  }
  const otherTag = { op: "throw", tagIdx: 1 } as const;
  const marked = { op: "throw", tagIdx: 0, [SOURCE_POS]: { file: "input.js", line: 42, column: 1 } } as const;
  m.functions.push(fn("other", 0, [global(1), call(0), otherTag]), fn("marked", 0, [global(1), call(0), marked]));
  return m;
}

it("outlines repeated single throws and retains catch payloads, handlers, and message effects", () => {
  const m = throwFixture();
  const out = onColumns((packed) => outlineTypeErrorThrows(packed, { construct: 0, tag: 0 }), m);
  assert.equal(out.functions.length - m.functions.length, 5);
  const [other, marked] = out.functions.slice(m.functions.length - 2);
  assert.deepEqual(other!.body[1], call(0));
  assert.deepEqual(marked!.body[0]![SOURCE_POS], { file: "input.js", line: 42, column: 1 });
  for (const mod of [m, out]) {
    const binary = Uint8Array.from(emitGc(mod));
    const { exports } = new WebAssembly.Instance(new WebAssembly.Module(binary));
    for (const [name, flag, value, trace] of [
      ["scalarSelect0", 1, 7, 13],
      ["scalarSelect1", 0, 10, 13],
      ["conditional0", 1, 7, 13],
      ["conditional1", 0, 10, 13],
      ["fixed1", 0, 8, 13],
      ["effect2", 0, 43, 123],
      ["paired0", 1, 7, 43],
      ["paired1", 0, 9, 43],
    ] as const) {
      const log = exports.log as WebAssembly.Global;
      log.value = 0;
      assert.equal((exports[name] as (n: number) => number)(flag), value, name);
      assert.equal(log.value, trace, name);
    }
  }
  const effect = out.functions.find((fn) => fn.name === "effect2")!;
  let originalMessage = false;
  let protectedCall = false;
  walkInstructionDag(effect.body, (op) => {
    if (op.op !== "try_table") return;
    originalMessage = op.body[0]?.op === "call" && op.body[0].funcIdx === 1;
    protectedCall = op.body[1]?.op === "call" && op.body[1].funcIdx >= m.functions.length;
  });
  assert(originalMessage && protectedCall);
  const paired = out.functions.find((fn) => fn.name === "paired0")!;
  let protectedPair = false;
  walkInstructionDag(paired.body, (op) => {
    if (op.op !== "try_table") return;
    protectedPair = op.body.at(-2)?.op === "call" && op.body.at(-1)?.op === "unreachable";
  });
  assert(protectedPair);
  assert(emitGc(out).length < emitGc(m).length);
});
