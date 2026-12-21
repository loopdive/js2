// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8379) The instructions a runtime body or a lowered IR body is written in before a backend is chosen: Wasm's
// arithmetic, variables, calls and control flow, and object operations that do not say how an object is stored.
// WasmGC gives each object operation one GC instruction (`neutral-to-gc.ts`); linear memory gives it an address.
//
// `NeutralInstr` leaves out both the GC instructions and the memory instructions, so the type checker keeps a body
// neutral. A `TypeHandle` names a declared record or sequence type, not a layout. A reference type in a `ValType` is
// read the same way: `ref` is an object of a declared type, `externref` a JavaScript value, `anyref` any object.

import type { BlockType, Instr, LocalDef, TryTableCatch, TypeHandle } from "./instructions.js";

type GcOp =
  | `struct.${string}`
  | `array.${string}`
  | `ref.${string}`
  | "any.convert_extern"
  | "extern.convert_any"
  | "i31.get_s"
  | "call_ref"
  | "return_call_ref";
type MemoryOp = `memory.${string}` | "data.drop" | `${string}.load${string}` | `${string}.store${string}`;
type NestedOp = "block" | "loop" | "if" | "try" | "try_table";
/** Arithmetic, variables, calls and branches: what a neutral body and a backend's body have in common. */
export type PlainInstr = Exclude<Instr, { op: GcOp | MemoryOp | NestedOp }>;

type NestedInstr =
  | { op: "block" | "loop"; blockType: BlockType; body: NeutralInstr[] }
  | { op: "if"; blockType: BlockType; then: NeutralInstr[]; else?: NeutralInstr[] }
  | { op: "try_table"; blockType: BlockType; body: NeutralInstr[]; catches: TryTableCatch[] };

export type ObjectOperation =
  // A record has named fields; `field` is the position in its declaration.
  | { op: "record.new"; type: TypeHandle }
  | { op: "record.get"; type: TypeHandle; field: number }
  | { op: "record.set"; type: TypeHandle; field: number }
  // A sequence has a fixed length and elements of one type. Every access outside it traps.
  | { op: "sequence.new_default"; type: TypeHandle }
  | { op: "sequence.new_fixed"; type: TypeHandle; length: number }
  | { op: "sequence.get"; type: TypeHandle }
  | { op: "sequence.get_unsigned"; type: TypeHandle }
  | { op: "sequence.set"; type: TypeHandle }
  | { op: "sequence.length" }
  | { op: "sequence.copy"; to: TypeHandle; from: TypeHandle }
  /** Without a type: the absent object of a field that can hold any object. */
  | { op: "object.null"; type?: TypeHandle }
  | { op: "object.is_null" }
  /** Traps on null. */
  | { op: "object.non_null" }
  /** Whether both operands are the same object. */
  | { op: "object.same" }
  /** Whether the operand is of the type or a subtype; false for null. */
  | { op: "object.is"; type: TypeHandle }
  /** The operand as an object of the type; traps when it is not one. */
  | { op: "object.as"; type: TypeHandle }
  /** The object a JavaScript value refers to, and back. */
  | { op: "value.to_object" }
  | { op: "value.from_object" };

export type NeutralInstr = PlainInstr | NestedInstr | ObjectOperation;

export interface NeutralFunction {
  readonly locals: LocalDef[];
  readonly body: NeutralInstr[];
}
