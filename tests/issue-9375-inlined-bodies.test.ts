// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { expect, it, vi } from "vitest";
import * as inline from "../src/ir/passes/inline-small.js";
import * as clones from "../src/ir/passes/monomorphize.js";
import { compileMulti } from "../src/index.js";
import { prepareWholeIrProgram } from "../src/ir/prepared-program/program-preparation.js";
import {
  prepareIrProgramAbiEntries,
  preparedIrDraftAbiLookup,
} from "../src/ir/prepared-program/program-abi-contracts.js";
import { withoutReplacedBodies } from "../src/ir/prepared-program/inlined-bodies.js";
import { irUnitFuncRef } from "../src/ir/core/callable-bindings.js";
import type { IrFunction, IrInstr } from "../src/ir/core/nodes.js";
import { requireProgram, sourceInput, sourcePacket, typedOptions } from "./helpers/typed-program-fixtures.js";
import { HOST_CLOCK } from "./helpers/prepared-stdout.js";

const parts = {
  "./math.ts": "export function twice(n:number){return n*2}",
  "./more.ts": 'import { twice } from "./math"; export function plus(n:number){return twice(n)+1}',
  "./entry.ts": 'import { plus } from "./more"; export function main(n:number){return plus(n)+1}',
};

const removed = (fn: IrFunction) =>
  fn.blocks.length === 1 && fn.blocks[0]!.terminator.kind === "unreachable" && fn.blocks[0]!.instrs.length === 0;
const names = (fns: readonly IrFunction[]) =>
  fns
    .filter(removed)
    .map((fn) => fn.name)
    .sort();

it("plans copies only while a unit is still used, including inside a branch", () => {
  const copies = vi.spyOn(inline, "inlineSmall");
  const variants = vi.spyOn(clones, "monomorphize");
  try {
    const constant = { ...parts, "./entry.ts": 'import {plus} from "./more"; export function main(){return plus(3)}' };
    const result = requireProgram(prepareWholeIrProgram(sourceInput(constant)));
    expect(names(result.ir.functions)).toEqual(["plus", "twice"]);
    expect(copies).not.toHaveBeenCalled();
    expect(variants).not.toHaveBeenCalled();
    const variable = {
      ...parts,
      "./entry.ts": 'import {plus} from "./more"; export function main(n:number){return n ? plus(n) : 1}',
    };
    requireProgram(prepareWholeIrProgram(sourceInput(variable)));
    expect(copies).toHaveBeenCalled();
  } finally {
    copies.mockRestore();
    variants.mockRestore();
  }
});

it("retires a chain of copied bodies across modules and keeps the declared units", () => {
  const before = sourcePacket(parts).packet.ir.functions;
  const after = requireProgram(prepareWholeIrProgram(sourceInput(parts))).ir.functions;
  expect(names(after)).toEqual(["plus", "twice"]);
  expect(after.map((fn) => fn.unitId)).toEqual(before.map((fn) => fn.unitId));
});

it("keeps a re-export through an alias and a separately compiled template", () => {
  const source = {
    ...parts,
    "./entry.ts": parts["./entry.ts"] + ';export { twice as also } from "./math"; function later(x:number){return x+1}',
  };
  const after = requireProgram(prepareWholeIrProgram(sourceInput(source))).ir.functions;
  expect(names(after)).toEqual(["plus"]);
  expect(after.some((f) => f.name === "later")).toBe(true);
});

it("follows the calls that remain, even inside a conditional", () => {
  const source = {
    ...parts,
    "./entry.ts": 'import { plus } from "./more"; export function main(n:number){return n > 0 ? plus(n) : 0}',
  };
  const { packet } = sourcePacket(source);
  const entries = prepareIrProgramAbiEntries(packet);
  const input = { ...packet, abi: preparedIrDraftAbiLookup(entries), policy: typedOptions.policy };
  const before = packet.ir.functions;
  const sameBodies = before.map((fn) => ({ ...fn }));
  expect(withoutReplacedBodies(input, new Set(), before, sameBodies)).toBe(sameBodies);
  const copied = requireProgram(prepareWholeIrProgram(sourceInput(parts))).ir.functions.find((f) => f.name === "main")!;
  const after = before.map((fn) => (fn.name === "main" ? copied : fn));
  const slots = withoutReplacedBodies(input, new Set(), before, after);
  expect(names(slots)).toEqual(["plus", "twice"]);
  const again = withoutReplacedBodies(input, new Set(), before, after);
  for (const [i, fn] of slots.entries()) expect(again[i]).toBe(fn);
  expect(withoutReplacedBodies({ ...input, wholeRuntime: true }, new Set(), before, after)).toBe(after);
  const alias = entries.find(
    (e) =>
      e.plan.intent.kind === "callable" && e.plan.intent.origin === "module-alias" && e.plan.displayName === "plus",
  )!;
  expect(withoutReplacedBodies(input, new Set([alias.plan.id]), before, after)).toBe(after);
});

it("retains a function taken as a value and the helper still called from its body", () => {
  const { packet } = sourcePacket(parts);
  const input = {
    ...packet,
    abi: preparedIrDraftAbiLookup(prepareIrProgramAbiEntries(packet)),
    policy: typedOptions.policy,
  };
  const before = packet.ir.functions;
  const plus = before.find((f) => f.name === "plus")!;
  const closure: IrInstr = {
    kind: "closure.new",
    liftedFunc: irUnitFuncRef(plus),
    signature: { params: plus.params.map((p) => p.type), returnType: plus.resultTypes[0]! },
    captureFieldTypes: [],
    captures: [],
    result: null,
    resultType: null,
  };
  const expose = (fn: IrFunction): IrFunction =>
    fn.name === "main"
      ? { ...fn, blocks: fn.blocks.map((block) => ({ ...block, instrs: [closure, ...block.instrs] })) }
      : fn;
  const copied = requireProgram(prepareWholeIrProgram(sourceInput(parts))).ir.functions.find((f) => f.name === "main")!;
  const after = before.map((fn) => (fn.name === "main" ? expose(copied) : fn));
  expect(withoutReplacedBodies(input, new Set(), before.map(expose), after)).toBe(after);
});

it("executes retained and inlined paths after a cross-file edit", async () => {
  for (const n of [2, 3]) {
    const source = {
      ...parts,
      "./math.ts": parts["./math.ts"].replace("*2", "*" + n),
      "./entry.ts": parts["./entry.ts"] + ';export {twice as also} from "./math";',
    };
    const result = await compileMulti(source, "./entry.ts", { target: "standalone", emitWat: false });
    expect(result.errors).toEqual([]);
    const instance = new WebAssembly.Instance(new WebAssembly.Module(Uint8Array.from(result.binary)), HOST_CLOCK);
    const api = instance.exports as Record<string, (n: number) => number>;
    expect(api.main!(7)).toBe(7 * n + 2);
    expect(api.also!(7)).toBe(7 * n);
  }
});
