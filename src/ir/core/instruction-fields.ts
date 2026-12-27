// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8838, #10053) The row of every instruction kind. The walks in `nodes.ts`, the IR text, the effects, the ownership and
// the checks read it. A row that is missing, or misses an operand or a buffer, does not compile.

import type { IrInstr, IrValueId } from "./nodes.js";
import { ARRAY_OPERATIONS } from "./operations/arrays.js";
import { CONTROL_FLOW } from "./operations/control-flow.js";
import { COERCIONS, DYNAMIC_OPERATIONS } from "./operations/dynamic-values.js";
import { ITERATOR_OPERATIONS, SUSPENSIONS } from "./operations/iteration.js";
import { EXTERN_OPERATIONS, OBJECT_OPERATIONS } from "./operations/objects.js";
import type {
  BufferField,
  BufferList,
  BufferValue,
  IrInstrKind,
  IrInstrOf,
  MemoryRule,
  OperandRule,
  OperandValue,
  Operation,
  Operations,
} from "./operations/operation.js";
import { SEQUENCE_LOOPS } from "./operations/sequence-loops.js";
import { STRING_OPERATIONS } from "./operations/strings.js";
import { VALUE_OPERATIONS } from "./operations/values.js";
import { GLOBAL_OPERATIONS, SLOT_OPERATIONS } from "./operations/variables.js";

export type { BufferValue, IrInstrKind, IrInstrOf, OperandValue } from "./operations/operation.js";

const OPERATIONS: Operations<IrInstrKind> = {
  ...VALUE_OPERATIONS,
  ...GLOBAL_OPERATIONS,
  ...SLOT_OPERATIONS,
  ...CONTROL_FLOW,
  ...DYNAMIC_OPERATIONS,
  ...COERCIONS,
  ...STRING_OPERATIONS,
  ...ARRAY_OPERATIONS,
  ...SEQUENCE_LOOPS,
  ...OBJECT_OPERATIONS,
  ...EXTERN_OPERATIONS,
  ...ITERATOR_OPERATIONS,
  ...SUSPENSIONS,
};

type BufferListField = {
  [K in IrInstrKind]: { [F in BufferField<K>]: IrInstrOf<K>[F] extends BufferList ? F : never }[BufferField<K>];
}[IrInstrKind];
const BUFFER_LIST = "bodies" satisfies BufferListField;

/** Whether a field holds one buffer per clause. The name decides: an empty list looks like an empty buffer. */
export const isBufferList = (name: string, _value: BufferValue): _value is BufferList => name === BUFFER_LIST;

/** Every kind, in the order of its number. */
export const INSTRUCTION_KINDS = Object.keys(OPERATIONS) as readonly IrInstrKind[];
const KIND_NUMBERS: ReadonlyMap<string, number> = new Map(INSTRUCTION_KINDS.map((kind, number) => [kind, number]));
/** (#9921) A small number for a column of kinds. */
export const kindNumber = (kind: IrInstrKind): number => KIND_NUMBERS.get(kind)!;

/** A row for readers that do not know the kind: its fields are lists of names. */
export interface OperationRow extends Pick<
  Operation,
  "result" | "throws" | "creates" | "control" | "anySlots" | "backends"
> {
  readonly operands: readonly (OperandRule & { readonly name: string })[];
  readonly operandNames: readonly string[];
  readonly buffers: readonly string[];
  readonly slots: readonly string[];
  /** Every field that holds a slot. */
  readonly slotFields: readonly string[];
  readonly slotRead?: string;
  readonly slotWritten?: string;
  readonly runsCode?: true | string;
  readonly reads?: MemoryRule;
  readonly writes?: MemoryRule;
}
type ListedNames = "operandNames" | "buffers" | "slots" | "slotFields";
type RowSource = Omit<OperationRow, "operands" | ListedNames> & {
  readonly operands: Readonly<Record<string, OperandRule>>;
  readonly buffers?: object;
  readonly slots?: object;
};

const NO_FIELDS = {
  result: undefined,
  runsCode: undefined,
  reads: undefined,
  writes: undefined,
  slotRead: undefined,
  slotWritten: undefined,
  anySlots: undefined,
  control: undefined,
  throws: undefined,
  creates: undefined,
};
/**
 * The rows as a map: every walk over the IR looks a kind up here, and a keyed read of the large literal is slow. All rows
 * have the same fields in the same order, so that the engine reads them as objects of one shape.
 */
const ROWS: ReadonlyMap<string, OperationRow> = new Map(
  Object.entries<RowSource>(OPERATIONS).map(([kind, row]) => {
    const operands = Object.entries(row.operands).map(([name, rule]) => ({ name, ...rule }));
    const slots = Object.keys(row.slots ?? {});
    const slotFields = [...slots, row.slotRead, row.slotWritten].filter((name) => name !== undefined);
    const buffers = Object.keys(row.buffers ?? {});
    const operandNames = operands.map(({ name }) => name);
    return [kind, { ...NO_FIELDS, ...row, operands, operandNames, buffers, slots, slotFields }];
  }),
);
export function rowOf(kind: IrInstrKind): OperationRow {
  return ROWS.get(kind) ?? unknownKind(kind);
}
/** A walk that skipped an unknown kind would miss its uses, or leave them unrenamed (#4070). */
export function unknownKind(kind: IrInstrKind): never {
  throw new Error(`ir/instruction-fields: no row for IR instruction kind ${kind}`);
}
/** Whether `instr`, of the row `row`, may run code of the program. */
export const runsCode = (instr: IrInstr, { runsCode: when }: OperationRow): boolean =>
  when === true || (when !== undefined && fieldOf<boolean>(instr, when));
/** What the field `name` of `instr` holds. */
export const fieldOf = <T>(instr: { readonly kind: IrInstrKind }, name: string): T =>
  (instr as unknown as Record<string, T>)[name]!;
/** The values of the operand `name` of `instr`, which is one or a list. */
export function valuesOf(instr: { readonly kind: IrInstrKind }, name: string): readonly IrValueId[] {
  const operand = fieldOf<OperandValue>(instr, name);
  return typeof operand === "number" ? [operand] : (operand ?? []);
}

export const operandFields = (kind: IrInstrKind): readonly string[] => rowOf(kind).operandNames;
export const bufferFields = (kind: IrInstrKind): readonly string[] => rowOf(kind).buffers;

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
