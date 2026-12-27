// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10053) The rows of the operations on strings and arrays, and what their readers make of them. */
import { describe, expect, it } from "vitest";
import { allocationEvidenceEffect } from "../src/ir/analysis/allocation-evidence/effect-rules.js";
import { verifyIrBackendLegality } from "../src/ir/analysis/backend-legality.js";
import { ownEffectsOf, stateSlotsOf } from "../src/ir/analysis/effects.js";
import { addressedMemory, type IrMemory } from "../src/ir/analysis/memory-kinds.js";
import { operandUses } from "../src/ir/analysis/operand-fates.js";
import { DESCRIBED_KINDS, rowOf, type DescribedInstr, type DescribedKind } from "../src/ir/core/instruction-fields.js";
import type { IrFunction, IrInstr, IrValueId } from "../src/ir/core/nodes.js";
import { type IrNumberBuffer, typedArrayType } from "../src/ir/core/number-buffers.js";
import type { IrPartialBackend } from "../src/ir/core/operations/operation.js";
import { type IrType, irVal } from "../src/ir/core/types.js";
import { checkDescribed } from "../src/ir/runtime/operation-verification.js";

const f64 = irVal({ kind: "f64" });
const OF_KIND: Readonly<Record<string, IrType>> = {
  i32: irVal({ kind: "i32" }),
  f64,
  string: { kind: "string" },
  dynamic: { kind: "dynamic" },
};
const buffer = { id: 1, name: "b", element: "int32" } as unknown as IrNumberBuffer;

/** An instruction of the kind whose operands are the values 0, 1, 2, … and whose result is value 9. */
function sample(kind: DescribedInstr["kind"], resultType: IrType | null): DescribedInstr {
  const { operands, slots } = rowOf(kind);
  return {
    kind,
    buffer,
    source: { ...buffer, id: 2 },
    operation: "copy",
    elementType: f64,
    body: [],
    alloc: 1,
    encodingEvidence: "ascii",
    ...(/load|store/.test(kind) && { access: "int32", alias: "same", offset: 0 }),
    ...Object.fromEntries(slots.map((name) => [name, 0])),
    ...Object.fromEntries(operands.map(({ name }, value) => [name, name === "elements" ? [value] : value])),
    result: resultType && 9,
    resultType,
  } as unknown as DescribedInstr;
}

function problems(instr: DescribedInstr, types: readonly (IrType | undefined)[]): string[] {
  const typeOf = new Map(
    types.flatMap((type, value) => (type ? [[value as unknown as IrValueId, type] as const] : [])),
  );
  const found: string[] = [];
  checkDescribed(instr, { typeOf, definitions: new Map(), numSlots: 1 }, (problem) => found.push(problem));
  return found;
}

/** Whether the backend has the instruction: every other type of the function is one that it has. */
function isLegal(instr: DescribedInstr, backend: IrPartialBackend): boolean {
  const block = {
    id: 0,
    blockArgs: [],
    blockArgTypes: [],
    instrs: [{ ...instr, resultType: null }],
    terminator: { kind: "return", values: [] },
  };
  const func = { name: "f", params: [], resultTypes: [], blocks: [block], valueCount: 10 } as unknown as IrFunction;
  return verifyIrBackendLegality(func, backend).length === 0;
}

const ALL_ADDRESSED = [...(addressedMemory() as ReadonlySet<string>)].join();
/** What happens to each operand, the memory it touches, its slots, and the backends beside WasmGC. */
const EXPECTED: Readonly<Record<DescribedKind, string>> = {
  "string.const": "linear,porffor",
  "string.concat": "carried,carried; linear,porffor",
  "string.repeat": "read,read; throws; linear",
  "string.eq": "read,read; linear",
  "string.len": "read; linear,porffor",
  "string.char_at": "carried,read; linear,porffor",
  "string.char_code_at": "read,read; linear,porffor",
  "vec.len": "read; reads vector length; linear,porffor",
  "vec.get": "read,read; reads vector elements; linear,porffor",
  "vec.set": "write,read,stored; writes vector elements; linear,porffor",
  "vec.set_length": "write,read; writes vector length; linear,porffor",
  "vec.new_fixed": "stored; creates; linear,porffor",
  "buffer.value": "",
  "buffer.get": "read; reads buffer 1",
  "buffer.set": "read,read; writes buffer 1",
  "buffer.fill": "read,read,read; writes buffer 1",
  "buffer.copy": "read,read,read; reads buffer 2; writes buffer 1",
  "buffer.matches": "read,read; reads buffer 1",
  "memory.load": "read; reads addressed i32.store; linear",
  "memory.store": "read,read; writes addressed i32.store; linear",
  "memory.bulk": `read,read,read; reads ${ALL_ADDRESSED}; writes ${ALL_ADDRESSED}; linear`,
  "memory.grow": `read; reads ${ALL_ADDRESSED}; writes ${ALL_ADDRESSED}; linear`,
  "forof.vec": "read; reads vector length,vector elements; slots 5",
  "forof.string": "opaque; reads any; slots 4",
};

/** The types of its operands and of its result. A dash stands for one that depends on the instruction, or is not checked. */
const TYPES: Readonly<Record<DescribedKind, string>> = {
  "string.const": "string",
  "string.concat": "-,-,string",
  "string.repeat": "string,f64,string",
  "string.eq": "-,-,i32",
  "string.len": "-,f64",
  "string.char_at": "-,i32,string",
  "string.char_code_at": "-,i32,f64",
  "vec.len": "-,-",
  "vec.get": "-,i32,-",
  "vec.set": "-,i32,-,-",
  "vec.set_length": "-,i32,-",
  "vec.new_fixed": "-,-",
  "buffer.value": "-",
  "buffer.get": "i32,-",
  "buffer.set": "i32,-,-",
  "buffer.fill": "i32,-,i32,-",
  "buffer.copy": "i32,i32,i32,-",
  "buffer.matches": "i32,i32,-",
  "memory.load": "i32,-",
  "memory.store": "i32,-,-",
  "memory.bulk": "i32,i32,i32,-",
  "memory.grow": "i32,i32",
  "forof.vec": "-,-",
  "forof.string": "-,-",
};

describe.each(DESCRIBED_KINDS)("#10053 the row of %s", (kind) => {
  const { operands, result } = rowOf(kind);
  const right = operands.map(({ type }) => (type ? OF_KIND[type] : undefined));
  const made = kind === "buffer.value" ? typedArrayType(buffer) : null;
  const produced = result ? OF_KIND[result]! : made;

  it("is plain data", () => expect(structuredClone(rowOf(kind))).toEqual(rowOf(kind)));

  it("touches, keeps and runs on what the table says", () => {
    const instr = sample(kind, produced);
    const { reads, writes, throws, creates } = ownEffectsOf(instr);
    const named = (memory: IrMemory): string => (memory === "any" ? memory : [...memory].join());
    const legal = (["linear", "bytecode", "porffor"] as const).filter((backend) => isLegal(instr, backend));
    const row = [
      operandUses(instr)
        .map(({ fate }) => fate)
        .join(),
      ...[`reads ${named(reads)}`, `writes ${named(writes)}`, throws && "throws", creates && "creates"],
      ...[`slots ${stateSlotsOf(instr).length}`, legal.join()],
    ];
    expect(row.filter((fact) => fact && !/^(reads|writes) $|^slots 0$/.test(fact)).join("; ")).toBe(EXPECTED[kind]);
  });

  it("names the types in the table", () => {
    const types = [...operands.map(({ type }) => type ?? "-"), result ?? "-"];
    expect(types.join()).toBe(TYPES[kind]);
  });

  it("accepts the types it names, and what it does not know", () => {
    const own = kind === "string.repeat" ? [] : problems(sample(kind, produced), []);
    expect(own).toEqual([]);
    expect(problems(sample(kind, produced), right)).toEqual([]);
  });

  it("finds each operand and the result of another type, a dynamic one too", () => {
    for (const [place, { name, type }] of operands.entries()) {
      if (!type) continue;
      for (const other of Object.keys(OF_KIND).filter((candidate) => candidate !== type))
        expect(problems(sample(kind, produced), right.with(place, OF_KIND[other]))).toContain(
          `${kind} ${name} must be ${type}, got ${other}`,
        );
    }
    if (result)
      expect(problems(sample(kind, OF_KIND.dynamic!), right)).toContain(
        `${kind} resultType must be ${result}, got dynamic`,
      );
  });
});

it("#10053 copies read addressed memory, fills do not", () => {
  const fill = { ...sample("memory.bulk", null), operation: "fill" } as DescribedInstr;
  expect(ownEffectsOf(fill).reads).toEqual(new Set());
});

it("#10053 a repetition has a result with a type", () => {
  const untyped = { ...sample("string.repeat", OF_KIND.string!), resultType: null } as DescribedInstr;
  expect(problems(untyped, [])).toEqual(["string.repeat must produce a string result"]);
});

it("#10053 finds a slot that the function lacks", () => {
  const loop = { ...sample("forof.string", null), strSlot: 1 } as DescribedInstr;
  expect(problems(loop, [])).toEqual(["forof.string strSlot 1 out of bounds (function has 1 slots)"]);
});

it.each(["vec.len", "vec.get", "vec.set"] as const)(
  "#10053 the allocation evidence agrees with the row of %s",
  (kind) => {
    const instr: IrInstr = sample(kind, null);
    const evidence = allocationEvidenceEffect(instr);
    const known = evidence.kind === "effects" ? evidence.ownership : [];
    const uses = operandUses(instr).map(({ value, fate }) => ({ value, op: fate === "stored" ? "escape" : fate }));
    expect(known.length).toBeGreaterThan(0);
    for (const event of known) expect(uses).toContainEqual(event);
  },
);
