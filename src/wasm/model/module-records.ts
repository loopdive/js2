// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import type { RecordRole } from "./record-roles.js";
import type { FuncHandle, TypeHandle, ValType, LocalDef, Instr } from "./instructions.js";
import type { NeutralInstr } from "./neutral-instructions.js";

export type TypeDef = FuncTypeDef | StructTypeDef | ArrayTypeDef | RecGroupDef | SubTypeDef;

export interface FuncTypeDef {
  kind: "func";
  name?: string;
  params: ValType[];
  results: ValType[];
}
export interface StructTypeDef {
  kind: "struct";
  name: string;
  fields: FieldDef[];
  /** Type index of the parent struct (for class inheritance sub-typing) */
  superTypeIdx?: TypeHandle;
  /** When true and superTypeIdx is set, emit sub_final instead of sub (leaf types in hierarchy) */
  final?: boolean;
  role?: RecordRole;
}
export interface ArrayTypeDef {
  kind: "array";
  name: string;
  element: ValType;
  mutable: boolean;
  role?: RecordRole;
}
export interface RecGroupDef {
  kind: "rec";
  types: TypeDef[];
}
export interface SubTypeDef {
  kind: "sub";
  name: string;
  superType: TypeHandle | null;
  final: boolean;
  type: StructTypeDef | ArrayTypeDef | FuncTypeDef;
}
export interface FieldDef {
  /** An immutable pending function argument that can carry the stored source text until it reaches the function bag. */
  keepsSourceText?: true;
  /** A collection size slot identifies the carrier and the location of its private list for evaluated startup. */
  weakCollectionList?: number;
  name: string;
  type: ValType;
  mutable: boolean;
  /**
   * An uninitialized optional numeric class field starts as JavaScript
   * `undefined`, represented in an f64 slot by the canonical signaling-NaN
   * sentinel rather than Wasm's numeric zero default.
   */
  undefinedDefault?: true;
  /**
   * The field's constructor initializer is a call proven to return the native
   * open `$Object` carrier (for example acorn's `this.options = getOptions()`).
   * This is an optimisation hint only: consumers must keep the canonical
   * dynamic fallback because the mutable field may subsequently be replaced.
   */
  dynamicObjectCarrier?: true;
  /**
   * The physical carrier was inferred as numeric, but whole-program source
   * analysis proved every definition/write produces a JS boolean (#2847).
   * Kept separate from ValType so finalize-time host boxing can recover the
   * boolean without changing the already-emitted struct storage ABI.
   */
  jsBoolean?: true;
  /**
   * This source property is only assigned on conditional/loop paths. A hidden
   * companion slot records per-instance own-property presence so an untouched
   * default slot is distinguishable from an explicit null/zero assignment.
   */
  presenceTracked?: true;
  /**
   * (#3780) Bit index of this field's presence flag inside the struct's packed
   * presence words. Only set together with {@link presenceTracked}. The word
   * holding it is the field named `$presence_<bit >>> 5>`; the mask is
   * `1 << (bit & 31)`. Packing matters for allocation volume: acorn's `Node`
   * carries 63 conditionally-assigned properties, which as one `i32` slot each
   * cost 252 bytes of every AST node — roughly half the object.
   */
  presenceBit?: number;
  /**
   * (#6867) The source property is declared optional (`k?: T`). A typed-ref
   * coercion from a shape that lacks this field may complete it with
   * `undefined` instead of failing its guarded downcast to null.
   */
  optional?: true;
}

/** Prepared strict equality and its linked native String arm. */
export interface LiteralStringEqualitySlots {
  readonly strictEq: FuncHandle;
  readonly equals: FuncHandle;
  readonly string: TypeHandle;
  readonly hashedString: TypeHandle;
}

/** The concatenation of a Prepared program for a backend whose texts do not grow in shared data. */
export interface CopyingConcatSlots {
  readonly batches?: readonly {
    readonly handle: FuncHandle;
    readonly locals: LocalDef[];
    readonly body: NeutralInstr[];
  }[];
  readonly strTypeIdx: TypeHandle;
  readonly anyStrTypeIdx: TypeHandle;
  readonly consStrTypeIdx: TypeHandle;
  readonly concat: FuncHandle;
  readonly locals: LocalDef[];
  readonly body: NeutralInstr[];
}

/** (#8853) What a pass over the texts of a finished Prepared program has to know about its functions. */
export interface ProgramTextSlots {
  /** The functions that make the texts too long for a constant. */
  readonly oversized: readonly { readonly make: FuncHandle; readonly text: string }[];
  /** The function whose last argument is the source text that a new function object keeps. */
  readonly keepSourceText?: FuncHandle;
  /** (#10258) The functions that make an error of the message that is their first argument. */
  readonly makeError: readonly FuncHandle[];
}

/** Physical slots owned by Prepared native invocation. Scoped adapters save and restore
 * these slots around calls, including exceptional exits. Unscoped writers publish
 * values for subsequent calls and must retain that effect. */
export interface InvocationContextSlots {
  /** The registered native TypeError constructor and its JavaScript exception tag. */
  typeError?: { construct: FuncHandle; tag: number };
  /** Pure ToBoolean and the interned, non-allocating Boolean constructor. */
  booleanDemand?: { check: FuncHandle; box: FuncHandle };
  globals: readonly [number, number, number];
  /** (#8782) [[Construct]]'s target and callee, where the program has them: an adapter clears them, in this order, on a throw. */
  constructRecord: readonly number[];
  adapters: readonly FuncHandle[];
  argumentHelpers?: readonly FuncHandle[];
  /**
   * Helpers that set the count and the further arguments for the direct call that follows. Its callee takes both and
   * leaves -1 and null, and the reader of the count traps on -1: nobody reads the state after a call.
   */
  publishers?: readonly FuncHandle[];
  /** Helpers with which the callee reads the further arguments, before the reader of the count takes the state. */
  extrasReaders?: readonly FuncHandle[];
  /** Source targets whose actual native method arm passes and returns JavaScript values without conversion. */
  sourceMethods?: {
    readonly undefinedGlobal: number;
    readonly dispatchers: readonly { handle: FuncHandle; arity: number }[];
    readonly targets: readonly {
      handle: FuncHandle;
      allocation: TypeHandle;
      self: TypeHandle;
      arity: number;
      unitId?: string;
    }[];
  };
}

/**
 * (#8781) What the realm-copy pass (`backend/wasmgc/program/realm-copies.ts`) copies a native realm by, on a module
 * whose program makes `count` realms: physical global indices, function handles and type indices.
 */
export interface RealmCopySlots {
  readonly count: number;
  /** The globals each realm has its own of: its identity, state, built-in functions and held objects. */
  readonly globals: readonly number[];
  /** The realm's identity, every built-in function's [[Realm]], and its state (above zero once initialized). */
  readonly realm: number;
  readonly state: number;
  /** The built-in function types, whose [[Realm]] field names the realm a routed function runs in. */
  readonly builtins: readonly TypeHandle[];
  /**
   * The closure root and ordinary object types, and the functions that create a source function's bag, an ordinary
   * object, in which a copy's versions name the copy as the function's realm.
   */
  readonly closures: { readonly root: TypeHandle; readonly object: TypeHandle; readonly inits: readonly FuncHandle[] };
  /** `(selector) -> global object`: initializes its realm. Each of its calls answers the next copy's. */
  readonly entry: FuncHandle;
  /** `(value) -> i32`, the type of the pass's `realm-of`. */
  readonly realmOfType: TypeHandle;
  /** The built-in `match`, which answers for a value of any realm: the first realm's nonzero answer. */
  readonly match: FuncHandle;
  /**
   * The dispatch of the unmodelled rows, which stops for a value of any realm: the first realm's stop. Each realm has
   * its own of the rows' stops, so a trap's innermost frame names the realm.
   */
  readonly unmodelled?: { readonly dispatch: FuncHandle; readonly stops: readonly FuncHandle[] };
  /**
   * Functions that run in the realm of their parameter `callee`: a function's [[Realm]]; their caller's, where it is a
   * proxy, whose own steps (its TypeErrors) are the running realm's; else the module's own.
   */
  readonly routed: readonly { readonly handle: FuncHandle; readonly callee: number }[];
  /** The globals of the built-in objects that do not store all of their keys, and what runs in the realm of such a one. */
  readonly partialObjects: { readonly globals: readonly number[]; readonly routed: readonly FuncHandle[] };
  /** The global that holds the built-in caller's closure, where the program installs one. */
  readonly installedCaller?: number;
  /** The proxy carrier, where the realm holds proxies. */
  readonly proxies?: TypeHandle;
  /**
   * Functions that refuse some of the realm's held objects in their parameter 0, each with
   * the receivers it must refuse where they are another realm's: a held object is one realm's, so each realm's
   * function refuses every other realm's too. `abort`: the receiver's named stop, where the realm has one.
   */
  readonly refusals: readonly {
    readonly handle: FuncHandle;
    readonly receivers: readonly { readonly receiver: readonly NeutralInstr[]; readonly abort?: FuncHandle }[];
  }[];
  /** The global object's key table, and a copy's: the realm's keys, none that the program's Scripts declare. */
  readonly globalKeys?: { readonly global: number; readonly init: readonly NeutralInstr[] };
}

/** `I`: what the bodies are written in, `NeutralInstr` before the backend lowers a Prepared program. */
export interface WasmFunction<I = Instr> {
  name: string;
  typeIdx: TypeHandle;
  locals: LocalDef[];
  body: I[];
  exported: boolean;
  /** The locals and the body in their final encoding, in place of the other two. */
  code?: Uint8Array;
  /** (#10017) Lowered from source: a function of the program, or one that the runtime has in JavaScript. */
  ofProgram?: true;
  /** (#9566) It runs the passes of a loop from its first parameter to its second. Several threads may each run some. */
  runsLoopPasses?: true;
}

export interface TagDef {
  name: string;
  /** Type index of the tag's function signature (params = exception values) */
  typeIdx: TypeHandle;
}

export interface Import {
  module: string;
  name: string;
  desc: ImportDesc;
}
export type ImportDesc =
  | { kind: "func"; typeIdx: TypeHandle }
  | { kind: "table"; elementType: string; min: number; max?: number }
  | { kind: "global"; type: ValType; mutable: boolean }
  | ({ kind: "memory" } & MemoryDef)
  | { kind: "tag"; typeIdx: TypeHandle };

export interface WasmExport {
  name: string;
  desc: { kind: "func" | "table" | "memory" | "global" | "tag"; index: number };
}
export interface MemoryDef {
  min: number;
  max?: number;
  /** (#9566) Several threads may use it. It needs a `max`. */
  shared?: true;
}
export interface Table {
  elementType: string;
  min: number;
  max?: number;
}
export interface Element<I = Instr> {
  tableIdx: number;
  offset: I[];
  funcIndices: FuncHandle[];
}
export interface GlobalDef<I = Instr> {
  name: string;
  type: ValType;
  mutable: boolean;
  init: I[];
}
