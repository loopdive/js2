// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The parts of a module of LLVM's IR that a translation needs. What only helps LLVM to optimize is left out. */

export type LlvmType =
  | { readonly kind: "void" }
  | { readonly kind: "integer"; readonly bits: number }
  | { readonly kind: "floating"; readonly bits: 16 | 32 | 64 | 80 }
  /** `space`: the kind of memory on a GPU; 0 is any, 1 the device's, 3 that of a work group. */
  | { readonly kind: "pointer"; readonly space: number }
  | { readonly kind: "array" | "vector"; readonly length: number; readonly of: LlvmType }
  | { readonly kind: "struct"; readonly fields: readonly LlvmType[]; readonly packed: boolean }
  | {
      readonly kind: "function";
      readonly returns: LlvmType;
      readonly parameters: readonly LlvmType[];
      readonly variadic: boolean;
    }
  /** A label, a token or metadata, or a struct without a definition. */
  | { readonly kind: "opaque"; readonly name: string };

export type Operand =
  | { readonly kind: "local" | "global"; readonly name: string }
  | { readonly kind: "integer"; readonly value: bigint }
  | { readonly kind: "floating"; readonly value: number }
  /** All bits are zero: `null` and `zeroinitializer`. */
  | { readonly kind: "zero" }
  /** Any value will do. */
  | { readonly kind: "undefined" }
  | { readonly kind: "bytes"; readonly bytes: Uint8Array }
  | { readonly kind: "aggregate"; readonly items: readonly Value[] }
  | { readonly kind: "constant"; readonly instruction: Instruction };

export interface Value {
  readonly type: LlvmType;
  readonly operand: Operand;
}

export type Instruction =
  | { readonly kind: "binary"; readonly operator: string; readonly left: Value; readonly right: Value }
  | { readonly kind: "compare"; readonly predicate: string; readonly left: Value; readonly right: Value }
  | { readonly kind: "negate" | "freeze"; readonly value: Value }
  | { readonly kind: "cast"; readonly operator: string; readonly value: Value; readonly to: LlvmType }
  | { readonly kind: "select"; readonly condition: Value; readonly then: Value; readonly else: Value }
  | { readonly kind: "load"; readonly type: LlvmType; readonly address: Value }
  | { readonly kind: "store"; readonly value: Value; readonly address: Value }
  /** The address of an element of `base`, which points at values of `of`. */
  | { readonly kind: "address"; readonly of: LlvmType; readonly base: Value; readonly indexes: readonly Value[] }
  | {
      readonly kind: "allocate";
      readonly type: LlvmType;
      readonly count: Value | undefined;
      readonly alignment: number;
    }
  | {
      readonly kind: "phi";
      readonly type: LlvmType;
      readonly incoming: readonly { readonly value: Value; readonly from: string }[];
    }
  | {
      readonly kind: "call";
      readonly callee: Operand;
      readonly returns: LlvmType;
      readonly arguments: readonly Value[];
      readonly next?: string;
    }
  | { readonly kind: "extract"; readonly from: Value; readonly path: readonly Value[] }
  | { readonly kind: "insert"; readonly into: Value; readonly value: Value; readonly path: readonly Value[] }
  | { readonly kind: "shuffle"; readonly left: Value; readonly right: Value; readonly mask: Value }
  /** Where a C++ exception arrives. */
  | { readonly kind: "landing"; readonly type: LlvmType }
  | { readonly kind: "jump"; readonly to: string }
  | { readonly kind: "branch"; readonly condition: Value; readonly then: string; readonly else: string }
  | {
      readonly kind: "switch";
      readonly value: Value;
      readonly otherwise: string;
      readonly cases: readonly { readonly value: bigint; readonly to: string }[];
    }
  | { readonly kind: "return"; readonly value: Value | undefined }
  | { readonly kind: "unreachable" };

export interface Statement {
  /** The name of the result. */
  readonly result: string | undefined;
  readonly instruction: Instruction;
  readonly line: number;
}

export interface Block {
  readonly name: string;
  readonly statements: readonly Statement[];
}

export interface LlvmParameter {
  readonly name: string;
  readonly type: LlvmType;
  /** The caller passes the address of a copy of such a value. */
  readonly byValue: LlvmType | undefined;
}

export interface LlvmFunction {
  readonly name: string;
  readonly returns: LlvmType;
  readonly parameters: readonly LlvmParameter[];
  readonly variadic: boolean;
  /** Undefined for a declaration. */
  readonly blocks: readonly Block[] | undefined;
  readonly line: number;
}

export interface LlvmGlobal {
  readonly name: string;
  readonly type: LlvmType;
  readonly space: number;
  readonly initializer: Operand | undefined;
  readonly alignment: number;
}

export interface LlvmModule {
  readonly functions: ReadonlyMap<string, LlvmFunction>;
  readonly globals: ReadonlyMap<string, LlvmGlobal>;
  /** What is annotated, such as the kernels of a GPU. */
  readonly kernels: ReadonlySet<string>;
}
