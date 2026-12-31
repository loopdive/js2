// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { expect, it } from "vitest";
import { literalLength, literalTexts } from "../src/backend/wasmgc/texts/literal-texts.js";
import { buildNativeWtf16LiteralInitializer } from "../src/runtime/wasmgc/values/string-literal-bodies.js";
import { createTailStringShape } from "../src/runtime/wasmgc/values/string-layouts.js";
import { startsAtRunTime } from "./helpers/evaluated-startup.js";
import { inColumns } from "./helpers/gc-module.js";
import { constant, neutralModule, nullable } from "./helpers/neutral-programs.js";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { literalFixtureTypes } from "./helpers/prepared-scope-scan-guard-witness.js";

const marker = "beginMagicLifecycle";
const literal = `function inner(a) { /* ${marker} ${"EDITOR.".repeat(80)}é€😀\ud800\0\udfff */ return a; }`;

it.each([
  ["a single call site", "let left, right; for (let i=0;i<2;i++) { const f=make(); if (i) right=f; else left=f; }"],
  ["shared text across call sites", "const left=make(), right=make();"],
])(
  "stores source bytes once for %s but creates fresh closures and prototypes",
  async (_, calls) => {
    const program = `function make() { return ${literal}; }
    let turn = 0;
    export function run() {
      ${calls}
      const source = Function.prototype.toString.call(left);
      left.prop = ++turn;
      if (left === right || left.prototype === right.prototype || right.prop !== undefined) throw 55;
      if (source !== String(right)) throw 29;
      return turn <= source.length ? source.charCodeAt(turn - 1) : -1;
    }`;
    const result = await compileAfterRpc(program, {
      target: "standalone",
      wholeProgram: { kind: "prepared-program-required", version: 1 },
      allowJs: true,
      scriptGoal: false,
      skipSemanticDiagnostics: true,
      fileName: "test.mjs",
    });
    if (!result.success) throw new Error(JSON.stringify(result.errors));
    const binary = result.binary!;
    expect(startsAtRunTime(binary)).toBe(false);
    expect(Buffer.from(binary).toString("latin1").split(marker)).toHaveLength(2);
    const module = new WebAssembly.Module(binary as BufferSource);
    const expected = String(new Function(`return (${literal});`)());
    for (let i = 0; i < 2; i++) {
      const { run } = new WebAssembly.Instance(module).exports as { run(): number };
      const units = Array.from({ length: expected.length }, () => run());
      expect(String.fromCharCode(...units)).toBe(expected);
      expect(run()).toBe(-1);
    }
  },
  60_000,
);

const layout = {
  nativeStrDataTypeIdx: 0,
  anyStrTypeIdx: 1,
  nativeStrTypeIdx: 2,
  hashedStrTypeIdx: 3,
  consStrTypeIdx: -1,
  utf8StrDataTypeIdx: -1,
  utf8StrTypeIdx: -1,
};

it("uses the same reader for a base-typed global and its concrete hashed string subtype", () => {
  const mod = neutralModule();
  mod.types.push(...literalFixtureTypes(layout));
  // Only together do the two texts pay for the decoder.
  for (const [index, type] of [nullable(1), { kind: "ref", typeIdx: 3 } as const].entries()) {
    const name = String(index);
    mod.globals.push({
      name,
      type,
      mutable: false,
      init: buildNativeWtf16LiteralInitializer(layout, name.repeat(300)),
    });
  }
  const texts = literalTexts(inColumns(mod), () => "read");
  expect([...texts.values()].map(({ form }) => form.string)).toEqual([3, 3]);
});

it("never substitutes a string for a record whose first field contains one", () => {
  const mod = neutralModule();
  mod.types.push(...literalFixtureTypes(layout), {
    name: "Wrapper",
    kind: "struct",
    fields: [{ name: "name", type: { kind: "eqref" }, mutable: false }],
  });
  mod.globals.push({
    name: "wrapper",
    type: { kind: "ref", typeIdx: 4 },
    mutable: false,
    init: [...buildNativeWtf16LiteralInitializer(layout, "nested".repeat(100)), { op: "record.new", type: 4 }],
  });
  expect(literalTexts(inColumns(mod), () => "read").size).toBe(0);
});

it("keeps a mutable tail's used count instead of replacing it with a hash", () => {
  const mod = neutralModule();
  const { parent, ...tail } = createTailStringShape({ kind: "ref" as const, typeIdx: 0 }, 2);
  mod.types.push(...literalFixtureTypes(layout), { ...tail, superTypeIdx: parent });
  const capacity = 640;
  mod.globals.push({
    name: "tail",
    type: { kind: "ref", typeIdx: 4 },
    mutable: false,
    init: [
      constant(capacity),
      constant(0),
      ...Array.from({ length: capacity }, () => constant(88)),
      { op: "sequence.new_fixed", type: 0, length: capacity },
      constant(17),
      { op: "record.new", type: 4 },
    ],
  });
  expect(literalTexts(inColumns(mod), () => "read").size).toBe(0);
});

it("leaves sources below the existing storage threshold inline", () => {
  const source = (length: number) => buildNativeWtf16LiteralInitializer(layout, "a".repeat(length));
  expect(literalLength(source(64), "kept")).toBeUndefined();
  expect(literalLength(source(65), "kept")).toBe(65);
});
