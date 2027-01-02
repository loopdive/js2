// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10053) What an IR operation is, in one row: its operands, its result, the memory and the slots it touches, and the
 * backends that have it. The walks, the effects, the ownership, the type rules and the backend checks read the row. It is
 * plain data, so that it can go to another thread.
 */
import type { IrMemoryKind } from "../call-effects.js";
import type { IrInstr, IrInstrBase, IrValueId } from "../nodes.js";
import type { IrNumberBuffer } from "../number-buffers.js";
import type { IrGlobalRef } from "../value-references.js";

export type IrInstrKind = IrInstr["kind"];
export type IrInstrOf<K extends IrInstrKind> = Extract<IrInstr, { readonly kind: K }>;

/** A field whose value is an operand or a list of operands. */
export type OperandValue = IrValueId | null | undefined | readonly IrValueId[];
type OwnField<K extends IrInstrKind> = Exclude<keyof IrInstrOf<K>, keyof IrInstrBase | "kind">;
export type OperandField<K extends IrInstrKind> = {
  [F in OwnField<K>]-?: IrInstrOf<K>[F] extends OperandValue ? F : never;
}[OwnField<K>];

/** What a field holds that carries instructions: one buffer, one per switch clause, or a try's catch clause. */
export type BufferList = readonly (readonly IrInstr[])[];
export type BufferValue = readonly IrInstr[] | BufferList | { readonly body: readonly IrInstr[] };
export type BufferField<K extends IrInstrKind> = {
  [F in OwnField<K>]-?: NonNullable<IrInstrOf<K>[F]> extends BufferValue
    ? F extends OperandField<K>
      ? never
      : F
    : never;
}[OwnField<K>];

type FieldOf<K extends IrInstrKind, Value, Name extends string = string> = {
  [F in OwnField<K>]-?: IrInstrOf<K>[F] extends Value ? F & Name : never;
}[OwnField<K>];

/**
 * - `read` / `write`: the instruction looks at the object or changes a field of it, and keeps no reference;
 * - `identity`: it compares the reference;
 * - `carried`: its result may be the operand or hold it;
 * - `stored`, `captured`, `returned`: a field, a closure or the caller has the reference afterwards;
 * - `opaque`: anything may have it.
 */
export type OperandFate = "read" | "write" | "identity" | "carried" | "stored" | "captured" | "returned" | "opaque";

/** What a value is, as `describeKind` names it. */
type ValueKind = "i32" | "f64" | "string" | "dynamic";

export interface OperandRule {
  /** `converted`: `carried`, or `read` where the result is a number. */
  readonly fate: OperandFate | "converted";
  /** Absent where the other operands or the instruction decide. */
  readonly type?: ValueKind;
}

/**
 * Kinds of memory by name, all memory (`any`), what a field of the instruction names (the kind itself, a buffer, a global
 * or the field of an object), or what a program addresses itself: the place of the `access`, or all of it without one.
 * `copied` is `addressed` for an instruction that copies. A field that is the same at any time (`unless`) counts as no memory.
 */
export type MemoryRule<
  BufferName extends string = string,
  GlobalName extends string = string,
  FieldName extends string = string,
  FlagName extends string = string,
  KindName extends string = string,
> =
  | "any"
  | "addressed"
  | "copied"
  | readonly IrMemoryKind[]
  | { readonly named: KindName }
  | { readonly buffer: BufferName }
  | { readonly global: GlobalName }
  | { readonly field: FieldName; readonly unless?: FlagName };
type MemoryOf<K extends IrInstrKind> = MemoryRule<
  FieldOf<K, IrNumberBuffer>,
  FieldOf<K, IrGlobalRef>,
  FieldOf<K, string>,
  FieldOf<K, boolean | undefined>,
  FieldOf<K, IrMemoryKind>
>;

export type IrPartialBackend = "linear";

export type Operation<K extends IrInstrKind = IrInstrKind> = {
  /** In evaluation order. */
  readonly operands: { readonly [F in OperandField<K>]-?: OperandRule };
  /** Absent if the instruction decides. */
  readonly result?: ValueKind | "none";
  /** It may run code of the program, always or where this field is set: any memory changes, and anything has the operands. */
  readonly runsCode?: true | FieldOf<K, boolean>;
  readonly reads?: MemoryOf<K>;
  readonly writes?: MemoryOf<K>;
  /** The slot of the function that a field names, which any other instruction may use too. */
  readonly slotRead?: FieldOf<K, number>;
  readonly slotWritten?: FieldOf<K, number>;
  /** It touches slots that it does not name. */
  readonly anySlots?: true;
  /** A jump, a throw or a suspension: nothing that touches memory crosses it, and it is never dropped. */
  readonly control?: true;
  /** It may throw or end the program. */
  readonly throws?: true;
  /** It makes an object with an identity of its own. */
  readonly creates?: true;
  /** WasmGC has every operation. */
  readonly backends: readonly IrPartialBackend[];
} & Listed<"buffers", BufferField<K>> &
  /** The slots it keeps its own state in. */
  Listed<"slots", FieldOf<K, number, `${string}Slot`>>;

/** An object with each of the fields, so that one that is left out does not compile. */
type Listed<Name extends string, Field extends PropertyKey> = [Field] extends [never]
  ? unknown
  : { readonly [N in Name]: { readonly [F in Field]-?: true } };

export type Operations<K extends IrInstrKind> = { readonly [P in K]: Operation<P> };

export const READ: OperandRule = { fate: "read" };
export const READ_I32: OperandRule = { fate: "read", type: "i32" };
export const WRITE: OperandRule = { fate: "write" };
export const CARRIED: OperandRule = { fate: "carried" };
export const STORED: OperandRule = { fate: "stored" };
export const CONVERTED: OperandRule = { fate: "converted" };
/** Code of the program, or its caller's own, has it afterwards. */
export const OPAQUE: OperandRule = { fate: "opaque" };
