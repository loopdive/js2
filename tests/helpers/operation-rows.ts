// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10053) Compares the row of an operation, and what its readers make of it, with a table in the test. */
import { describe, expect, it } from "vitest";
import { verifyIrBackendLegality } from "../../src/ir/analysis/backend-legality.js";
import { ownEffectsOf, stateSlotsOf } from "../../src/ir/analysis/effects.js";
import type { IrMemory } from "../../src/ir/analysis/memory-kinds.js";
import { operandUses } from "../../src/ir/analysis/operand-fates.js";
import { rowOf, type IrInstrKind } from "../../src/ir/core/instruction-fields.js";
import type { IrFunction, IrInstr, IrValueId } from "../../src/ir/core/nodes.js";
import { type IrNumberBuffer, typedArrayType } from "../../src/ir/core/number-buffers.js";
import type { IrPartialBackend } from "../../src/ir/core/operations/operation.js";
import { irVal, type IrType } from "../../src/ir/core/types.js";
import { checkOperation } from "../../src/ir/runtime/operation-verification.js";
import { JS_TAG_DOMAIN, JS_TAG_IDS } from "../../src/ir/runtime/js-tag-domain.js";

const f64 = irVal({ kind: "f64" });
export const OF_KIND: Readonly<Record<string, IrType>> = {
  i32: irVal({ kind: "i32" }),
  f64,
  string: { kind: "string" },
  dynamic: { kind: "dynamic" },
};
const buffer = { id: 1, name: "b", element: "int32" } as unknown as IrNumberBuffer;

const LISTS: ReadonlySet<string> = new Set(["elements", "args", "values", "captures", "captureArgs", "inits", "nexts"]);

/** An instruction of the kind whose operands are the values 0, 1, 2, … and whose result is value 9. */
export function sample(kind: IrInstrKind, resultType: IrType | null, fields: object = {}): IrInstr {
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
    toType: { kind: "dynamic" },
    tagId: JS_TAG_IDS.NumberF64,
    count: 1,
    formals: 1,
    target: { name: "F", binding: { kind: "unit" } },
    ...(/load|store/.test(kind) && { access: "int32", alias: "same", offset: 0 }),
    ...Object.fromEntries(slots.map((name) => [name, 0])),
    ...Object.fromEntries(operands.map(({ name }, value) => [name, LISTS.has(name) ? [value] : value])),
    result: resultType && 9,
    resultType,
    ...fields,
  } as unknown as IrInstr;
}

export function problems(instr: IrInstr, types: readonly (IrType | undefined)[]): string[] {
  const typeOf = new Map(
    types.flatMap((type, value) => (type ? [[value as unknown as IrValueId, type] as const] : [])),
  );
  const found: string[] = [];
  checkOperation(instr, { typeOf, definitions: new Map(), numSlots: 1, domain: JS_TAG_DOMAIN }, (problem) =>
    found.push(problem),
  );
  return found;
}

/** Whether the backend has the instruction: every other type of the function is one that it has. */
function isLegal(instr: IrInstr, backend: IrPartialBackend): boolean {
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

/** What happens to each operand, the memory it touches, its slots, and the backends beside WasmGC. */
type Facts = string;
/** The types of its operands and of its result. A dash stands for one that depends on the instruction, or is not checked. */
type Types = string;
export type RowTable<Kind extends IrInstrKind> = Readonly<
  Record<Kind, readonly [Facts, Types, fields?: Readonly<Record<string, unknown>>]>
>;

/** Compares the rows with tables that do not come from them, and what the readers make of a row with the row. */
export function describeRows<Kind extends IrInstrKind>(issue: string, table: RowTable<Kind>): void {
  describe.each(Object.keys(table) as Kind[])(`${issue} the row of %s`, (kind) => checkRow(kind, ...table[kind]));
}

function checkRow(kind: IrInstrKind, facts: Facts, types: Types, fields?: object): void {
  const { operands, result } = rowOf(kind);
  const right = operands.map(({ type }) => (type ? OF_KIND[type] : undefined));
  const made = kind === "buffer.value" ? typedArrayType(buffer) : null;
  const produced = result && result !== "none" ? OF_KIND[result]! : made;

  it("is plain data", () => expect(structuredClone(rowOf(kind))).toEqual(rowOf(kind)));

  it("touches, keeps and runs on what the table says", () => {
    const instr = sample(kind, produced, fields);
    const { reads, writes, throws, creates, control, allSlots, readSlots, writeSlots } = ownEffectsOf(instr);
    const named = (memory: IrMemory): string => (memory === "any" ? memory : [...memory].join());
    const state = stateSlotsOf(instr);
    const legal = (["linear", "bytecode", "porffor"] as const).filter((backend) => isLegal(instr, backend));
    const row = [
      operandUses(instr)
        .map(({ fate }) => fate)
        .join(),
      ...[`reads ${named(reads)}`, `writes ${named(writes)}`, throws && "throws", creates && "creates"],
      ...[control && "control", allSlots && "any slot"],
      ...[
        `slots ${state.length}`,
        `reads slot ${[...readSlots]}`,
        `writes slot ${[...writeSlots].filter((slot) => !state.includes(slot))}`,
      ],
      legal.join(),
    ];
    expect(row.filter((fact) => fact && !/^(reads|writes) (slot )?$|^slots 0$/.test(fact)).join("; ")).toBe(facts);
  });

  it("names the types in the table", () => {
    expect([...operands.map(({ type }) => type ?? "-"), result ?? "-"].join()).toBe(types);
  });

  it("accepts the types it names, and what it does not know", () => {
    expect(problems(sample(kind, produced, fields), [])).toEqual([]);
    expect(problems(sample(kind, produced, fields), right)).toEqual([]);
  });

  it("finds each operand and the result of another type", () => {
    for (const [place, { name, type }] of operands.entries()) {
      if (!type) continue;
      for (const other of Object.keys(OF_KIND).filter((candidate) => candidate !== type))
        expect(problems(sample(kind, produced, fields), right.with(place, OF_KIND[other]))).toContain(
          `${kind} ${name} must be ${type}, got ${other}`,
        );
    }
    if (!result) return;
    const other = result === "dynamic" ? "f64" : "dynamic";
    expect(problems(sample(kind, OF_KIND[other]!, fields), right)).toContain(
      result === "none" ? `${kind} must not produce a value` : `${kind} resultType must be ${result}, got ${other}`,
    );
  });
}
