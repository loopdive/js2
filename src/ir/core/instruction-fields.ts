// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8838) Which fields of each instruction kind hold SSA operands and which hold nested instruction buffers, once and
// as data. The walks in `nodes.ts` and the IR text read it. The types below derive both sets from the declarations in
// `nodes.ts`, so a kind, an operand or a buffer that is missing here is a compile error.

import type { IrInstr, IrValueId } from "./nodes.js";
import { ARRAY_OPERATIONS } from "./operations/arrays.js";
import type {
  BufferField,
  BufferList,
  BufferValue,
  IrInstrKind,
  IrInstrOf,
  MemoryRule,
  OperandField,
  OperandRule,
  OperandValue,
  Operation,
} from "./operations/operation.js";
import { SEQUENCE_LOOPS } from "./operations/sequence-loops.js";
import { STRING_OPERATIONS } from "./operations/strings.js";

export type { BufferValue, OperandValue } from "./operations/operation.js";

/** (#10053) The operations with a whole row. Of the others, only the operands and the buffers are listed below. */
const DESCRIBED = { ...STRING_OPERATIONS, ...ARRAY_OPERATIONS, ...SEQUENCE_LOOPS };
export type DescribedKind = keyof typeof DESCRIBED;
export const DESCRIBED_KINDS = Object.keys(DESCRIBED) as readonly DescribedKind[];
export type DescribedInstr = IrInstrOf<DescribedKind>;

interface InstrFields<K extends IrInstrKind> {
  /** In evaluation order. */
  readonly operands?: readonly OperandField<K>[];
  /** In evaluation order; an operand such as a loop's `condValue` is read after the buffer that defines it. */
  readonly buffers?: readonly BufferField<K>[];
}

const value = { operands: ["value"] } as const;
const binary = { operands: ["lhs", "rhs"] } as const;
const none = {} as const;

const IR_INSTR_FIELDS = {
  const: none,
  call: { operands: ["args"] },
  intrinsic: { operands: ["args"] },
  "global.get": none,
  "global.set": value,
  binary,
  unary: { operands: ["rand"] },
  select: { operands: ["condition", "whenTrue", "whenFalse"] },
  if: { operands: ["cond", "thenValue", "elseValue"], buffers: ["then", "else"] },
  "raw.wasm": none,
  box: value,
  unbox: value,
  "tag.test": value,
  "dyn.truthy": value,
  "dyn.undefined": none,
  "dyn.typeof": value,
  "dyn.to_string": value,
  "dyn.json_stringify": value,
  "dyn.object_tag": value,
  "dyn.construct": { operands: ["callee", "args"] },
  "dyn.string_carrier": value,
  "dyn.arguments_length": none,
  "dyn.current_this": none,
  "dyn.global_object": none,
  "dyn.instanceof_fn": value,
  "dyn.instanceof": { operands: ["value", "target"] },
  "dyn.publish_argc": none,
  "dyn.own_property": { operands: ["receiver", "key"] },
  "dyn.to_number": value,
  "dyn.eq": binary,
  "dyn.member_get": { operands: ["recv", "key"] },
  "dyn.member_set": { operands: ["recv", "key", "value"] },
  ...STRING_OPERATIONS,
  "fnctor.new": { operands: ["captureArgs", "args", "constructorIdentity"] },
  "fnctor.get": value,
  "object.new": { operands: ["values"] },
  "object.get": value,
  "object.set": { operands: ["value", "newValue"] },
  "object.temporary": value,
  "closure.new": { operands: ["captures"] },
  "closure.cap": { operands: ["self"] },
  "closure.call": { operands: ["callee", "args"] },
  "refcell.new": value,
  "refcell.get": { operands: ["cell"] },
  "refcell.set": { operands: ["cell", "value"] },
  "class.new": { operands: ["args"] },
  "class.super_init": { operands: ["args", "self"] },
  "class.super_call": { operands: ["receiver", "args"] },
  "class.get": value,
  "class.set": { operands: ["value", "newValue"] },
  "class.call": { operands: ["receiver", "args"] },
  "class.instanceof": value,
  "class.static_call": { operands: ["args"] },
  "slot.read": none,
  "slot.write": value,
  ...ARRAY_OPERATIONS,
  "forof.vec": SEQUENCE_LOOPS["forof.vec"],
  "coerce.to_externref": value,
  "coerce.from_externref": value,
  "iter.new": { operands: ["iterable"] },
  "iter.next": { operands: ["iter"] },
  "iter.done": { operands: ["resultObj"] },
  "iter.value": { operands: ["resultObj"] },
  "iter.return": { operands: ["iter"] },
  "forof.iter": { operands: ["iterable"], buffers: ["body"] },
  "gen.push": value,
  "gen.epilogue": none,
  "gen.yieldStar": { operands: ["inner"] },
  "gen.setReturn": value,
  "gen.start": { operands: ["operand"] },
  "gen.yield": { operands: ["operand"] },
  "forof.string": SEQUENCE_LOOPS["forof.string"],
  throw: value,
  try: { buffers: ["body", "catchClause", "finallyBody"] },
  "early.return": value,
  "extern.new": { operands: ["args"] },
  "extern.call": { operands: ["receiver", "args"] },
  "extern.prop": { operands: ["receiver"] },
  "extern.propSet": { operands: ["receiver", "value"] },
  "extern.regex": none,
  "loop.param": none,
  "while.loop": { operands: ["inits", "condValue", "nexts"], buffers: ["params", "cond", "body"] },
  "for.loop": { operands: ["inits", "condValue", "nexts"], buffers: ["params", "cond", "body", "update"] },
  "br.label": none,
  "if.stmt": { operands: ["cond"], buffers: ["then", "else"] },
  "labeled.block": { buffers: ["body"] },
  switch: { operands: ["disc"], buffers: ["bodies"] },
  await: { operands: ["operand"] },
  "async.return": value,
  "async.throw": { operands: ["reason"] },
} as const satisfies { readonly [K in IrInstrKind]: K extends DescribedKind ? Operation<K> : InstrFields<K> };

/** `kind.field` for each operand or buffer that a kind declares and its row leaves out. */
type Listed<K extends IrInstrKind> = {
  [P in "operands" | "buffers"]: (typeof IR_INSTR_FIELDS)[K] extends { readonly [Q in P]: readonly (infer F)[] }
    ? F
    : never;
}["operands" | "buffers"];
type UnlistedField = {
  [K in Exclude<IrInstrKind, DescribedKind>]: `${K}.${Exclude<OperandField<K> | BufferField<K>, Listed<K>> & string}`;
}[Exclude<IrInstrKind, DescribedKind>];
/** Fails to compile, naming the field, when a row is incomplete. */
type AssertNever<T extends never> = T;
export type IrInstrFieldsAreComplete = AssertNever<UnlistedField>;

type BufferListField = {
  [K in IrInstrKind]: { [F in BufferField<K>]: IrInstrOf<K>[F] extends BufferList ? F : never }[BufferField<K>];
}[IrInstrKind];
const BUFFER_LIST = "bodies" satisfies BufferListField;
export type BufferListsAreComplete = AssertNever<Exclude<BufferListField, typeof BUFFER_LIST>>;

/** Whether a field holds one buffer per clause. The name decides: an empty list looks like an empty buffer. */
export const isBufferList = (name: string, _value: BufferValue): _value is BufferList => name === BUFFER_LIST;

interface FieldNames {
  readonly operands: readonly string[];
  readonly buffers: readonly string[];
}
/** A list, or the keys of a row. */
type Fields = readonly string[] | object | undefined;
const namesIn = (fields: Fields = []): readonly string[] => (Array.isArray(fields) ? fields : Object.keys(fields));

/** The rows as a map: every walk over the IR looks a kind up here, and a keyed read of the large literal is slow. */
const LAYOUTS: ReadonlyMap<string, FieldNames> = new Map(
  Object.entries<{ readonly operands?: Fields; readonly buffers?: Fields }>(IR_INSTR_FIELDS).map(
    ([kind, { operands, buffers }]) => [kind, { operands: namesIn(operands), buffers: namesIn(buffers) }],
  ),
);
function layoutOf(kind: IrInstrKind): FieldNames {
  const layout = LAYOUTS.get(kind);
  // A walk that skipped an unknown kind would miss its uses, or leave them unrenamed (#4070).
  if (layout === undefined) throw new Error(`ir/instruction-fields: no row for IR instruction kind ${kind}`);
  return layout;
}

/** Every kind, in the order of its number. */
export const INSTRUCTION_KINDS = [...LAYOUTS.keys()] as readonly IrInstrKind[];
const KIND_NUMBERS: ReadonlyMap<string, number> = new Map(INSTRUCTION_KINDS.map((kind, number) => [kind, number]));
/** (#9921) A small number for a column of kinds. */
export const kindNumber = (kind: IrInstrKind): number => KIND_NUMBERS.get(kind)!;

/** A row for readers that do not know the kind: its fields are lists of names. */
export interface OperationRow extends Pick<Operation, "result" | "throws" | "creates" | "backends"> {
  readonly operands: readonly (OperandRule & { readonly name: string })[];
  readonly slots: readonly string[];
  readonly reads?: MemoryRule;
  readonly writes?: MemoryRule;
}
type RowSource = Omit<OperationRow, "operands" | "slots"> & {
  readonly operands: Readonly<Record<string, OperandRule>>;
  readonly slots?: object;
};
const ROWS: ReadonlyMap<string, OperationRow> = new Map(
  Object.entries<RowSource>(DESCRIBED).map(([kind, row]) => [
    kind,
    {
      ...row,
      operands: Object.entries(row.operands).map(([name, rule]) => ({ name, ...rule })),
      slots: namesIn(row.slots),
    },
  ]),
);
export const isDescribed = (instr: IrInstr): instr is DescribedInstr => ROWS.has(instr.kind);
export const rowOf = (kind: DescribedKind): OperationRow => ROWS.get(kind)!;
/** What the field `name` of `instr` holds. */
export const fieldOf = <T>(instr: IrInstr, name: string): T => (instr as unknown as Record<string, T>)[name]!;

export const operandFields = (kind: IrInstrKind): readonly string[] => layoutOf(kind).operands;
export const bufferFields = (kind: IrInstrKind): readonly string[] => layoutOf(kind).buffers;

/** Rebuild `instr` with `mapField` applied to the fields `names`; the original `instr` when none changed. */
export function mapFields<T>(
  instr: IrInstr,
  names: readonly string[],
  mapField: (field: T, name: string) => T,
): IrInstr {
  let changed: Record<string, T> | undefined;
  for (const name of names) {
    const field = (instr as unknown as Record<string, T>)[name] as T;
    const mapped = mapField(field, name);
    if (mapped !== field) (changed ??= {})[name] = mapped;
  }
  return changed ? ({ ...instr, ...changed } as IrInstr) : instr;
}

/** Rebuild `instr` with each operand replaced by `mapUse(operand)`; the original `instr` when none changed. */
export function mapDirectUses(instr: IrInstr, mapUse: (use: IrValueId) => IrValueId): IrInstr {
  return mapFields<OperandValue>(instr, operandFields(instr.kind), (operand) => {
    if (typeof operand === "number") return mapUse(operand);
    if (!operand) return operand;
    const uses = operand.map((use) => mapUse(use));
    return uses.every((use, index) => use === operand[index]) ? operand : uses;
  });
}
