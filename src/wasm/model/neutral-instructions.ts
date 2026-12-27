// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8379) The instructions a runtime body or a lowered IR body is written in before a backend is chosen: Wasm's
// arithmetic, variables, calls and control flow, and object operations that do not say how an object is stored.
// WasmGC gives each object operation one GC instruction (`neutral-to-gc.ts`); linear memory gives it an address.
//
// `NeutralInstr` leaves out both the GC instructions and the memory instructions, so the type checker keeps a body
// neutral. A `TypeHandle` names a declared record or sequence type, not a layout. A reference type in a `ValType` is
// read the same way: `ref` is an object of a declared type, `externref` a JavaScript value, `anyref` any object.

import type { OrderRelation } from "../../shared/contracts/number-comparisons.js";
import type {
  BlockType,
  FuncHandle,
  Instr,
  LocalDef,
  Positioned,
  RareArm,
  TryTableCatch,
  TypeHandle,
} from "./instructions.js";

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

/** Interfaces, because an instruction union can refer to itself only through one. */
export interface Block<Op extends "block" | "loop", I> {
  op: Op;
  blockType: BlockType;
  body: I[];
}
/** (#8531) `ofProgram`: a loop of the compiled program, not of a runtime body. Its passes may be many and allocate much. */
export interface Loop<I> extends Block<"loop", I> {
  ofProgram?: true;
}
export interface Conditional<I> {
  op: "if";
  blockType: BlockType;
  then: I[];
  else?: I[];
  rare?: RareArm;
}
export interface TryTable<I> {
  op: "try_table";
  blockType: BlockType;
  body: I[];
  catches: TryTableCatch[];
}
export type NestedInstr =
  | Block<"block", NeutralInstr>
  | Loop<NeutralInstr>
  | Conditional<NeutralInstr>
  | TryTable<NeutralInstr>;

/**
 * (#8493) A loop over sequences of one type that only reads them, for a backend that can look at several elements at
 * once. The elements are characters of 16 bits, and (#9490) the elements of `find` may also be bytes.
 *
 * - `equal`: `[a, aStart, b, bStart, count] -> [i32]`, whether the `count` elements are the same. `count` is at least zero.
 * - `search`: `[a, aStart, b, bStart, length, from, last] -> [i32]`, the first place between `from` and `last`, both
 *   included and counted from `aStart`, where the `length` elements of `b` stand; -1 when there is none. `length` is at
 *   least one and `from` at least zero.
 * - `find`: `[a, aStart, count, element] -> [i32]`, the first place among `count` ones, counted from `aStart`, where the
 *   value `element` stands, or -1 when absent. `element` fits the unsigned lane and `count` is at least zero.
 *
 * Every element the operands name lies in its sequence; otherwise the scan traps, at the latest where it reads one
 * outside. When there is none to read, because `count` is zero or `from` lies behind `last`, a backend may still trap
 * for a sequence that is null or a start outside of it. `body` defines the result, from the same operands. No branch
 * leaves it, and nothing reads its variables behind it.
 */
export interface SequenceScan {
  op: "sequence.scan";
  scan: "equal" | "search" | "find";
  type: TypeHandle;
  body: NeutralInstr[];
}

/** How many elements `sequence.matches` compares. */
export const MATCHED_ELEMENTS = 16;

/**
 * (#9110) `[sequence, index, value] -> [i32]`: how many elements in turn are in `relation` to `value`, up to
 * {@link MATCHED_ELEMENTS}. The first one is at `index`, and the next ones lie behind it, or before it for the
 * `direction` -1. All of them lie in the sequence, and elements are of type i32, compared with their sign.
 * Only a backend whose objects lie in linear memory has it.
 */
export interface SequenceMatches {
  op: "sequence.matches";
  relation: OrderRelation;
  direction: 1 | -1;
  type: TypeHandle;
}

/** Type handles of objects no program declares: any object, an object `object.same` compares, a 31-bit integer. */
export const ANY_OBJECT = -18;
export const COMPARABLE_OBJECT = -19;
export const SMALL_INTEGER = -20;
/** The type of no object: its `object.null` is the absent object of a field of any record or sequence type, or of any object. */
export const NO_OBJECT = -15;

export interface ElementAccess {
  op: "sequence.get" | "sequence.get_unsigned" | "sequence.set";
  type: TypeHandle;
  /** The program has made sure that the index names an element, so a backend that would have to test it does not. */
  inBounds?: true;
}

/**
 * An allocation of the type `record`, a subtype of `object`, that a program can do without: the function
 * `createWithPrototype` makes the ordinary object instead, or chooses between both where the record has a `view`. So a
 * pass may allow it only once the realm is there, which is when `initialize` has set the global `state`.
 */
export interface RecordFactory {
  readonly state: number;
  readonly initialize: number;
  readonly object: TypeHandle;
  readonly record: TypeHandle;
  readonly createWithPrototype: number;
  readonly view?: TypeHandle;
}

/** That `record.set` writes the value of a property descriptor, and that it is always the own one of this literal key. */
export interface WrittenKey {
  /** The global with the key. */
  readonly key: number;
  readonly name: string;
}

/** What a method object says of itself: the allocation of `type` puts `tag`, a constant before it, into its last `field`. */
export interface MethodTag {
  readonly type: TypeHandle;
  readonly field: number;
  readonly tag: number;
}

export type ObjectOperation =
  // A record has named fields; `field` is the position in its declaration.
  // (#9205) `isTemporary`: nothing reaches the record any more when the function that makes it ends.
  | {
      op: "record.new";
      type: TypeHandle;
      sourceClosure?: { target: FuncHandle; method?: string };
      isTemporary?: true;
      factory?: RecordFactory;
      methodTag?: MethodTag;
    }
  | { op: "record.get"; type: TypeHandle; field: number }
  | { op: "record.set"; type: TypeHandle; field: number; writtenKey?: WrittenKey }
  // A sequence has a fixed length and elements of one type. Every access outside it traps.
  | { op: "sequence.new"; type: TypeHandle }
  | { op: "sequence.new_default"; type: TypeHandle }
  | { op: "sequence.new_fixed"; type: TypeHandle; length: number }
  | ElementAccess
  // (#8495) As many elements side by side as a `v128` holds. The program has made sure that the sequence has them.
  | { op: "sequence.get_lanes" | "sequence.set_lanes"; type: TypeHandle }
  | { op: "sequence.length" }
  | { op: "sequence.copy"; to: TypeHandle; from: TypeHandle }
  | { op: "sequence.fill"; type: TypeHandle }
  | SequenceScan
  | SequenceMatches
  /** Without a type: the absent object of a field that can hold any object. */
  | { op: "object.null"; type?: TypeHandle }
  | { op: "object.is_null" }
  /** Traps on null. */
  | { op: "object.non_null" }
  /** (#9568) Nothing reaches the operand any more when the function that runs this ends. */
  | { op: "object.temporary" }
  /** Whether both operands are the same object. */
  | { op: "object.same" }
  /** Whether the operand is of the type or a subtype; false for null. */
  | { op: "object.is"; type: TypeHandle; nullable?: undefined }
  /** Whether the operand is null or an object `object.same` compares. */
  | { op: "object.is"; type: typeof COMPARABLE_OBJECT; nullable: true }
  /**
   * The operand as an object of the type; traps when it is not one. Only a `nullable` cast lets null through.
   * `proven`: the program has made sure that it is one, so a backend that would have to test it does not.
   */
  | { op: "object.as"; type: TypeHandle; nullable?: true; proven?: true }
  /** The null reference among JavaScript values. */
  | { op: "value.null" }
  /** The object a JavaScript value refers to, and back. */
  | { op: "value.to_object" }
  | { op: "value.from_object" }
  /** An integer as an object, and back. The program boxes only one that fits 31 bits. */
  | { op: "integer.box" }
  | { op: "integer.unbox" }
  /** A function as a value. `type` is its declared signature. */
  | { op: "function.null" }
  | { op: "function.value"; function: FuncHandle }
  | { op: "function.call"; type: TypeHandle }
  /** (#8731) `function.call` that gives up its caller's frame, as `return_call` does. */
  | { op: "function.tail_call"; type: TypeHandle };

export type NeutralInstr = PlainInstr | ((NestedInstr | ObjectOperation) & Positioned);
/** What the IR lowering writes: neutral operations, and backend instructions where no neutral operation exists yet. */
export type LoweredInstr =
  | Instr
  | ((
      | ObjectOperation
      | Block<"block", LoweredInstr>
      | Loop<LoweredInstr>
      | Conditional<LoweredInstr>
      | TryTable<LoweredInstr>
    ) &
      Positioned);

export interface NeutralFunction {
  readonly locals: LocalDef[];
  readonly body: NeutralInstr[];
}
