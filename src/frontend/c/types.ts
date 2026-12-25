// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The types of C with the sizes of a machine whose addresses have 32 bits, as Clang has them for `wasm32`. */
import type { MemoryAccess } from "../../ir/core/memory-access.js";
import type { NumberKind } from "../../ir/core/machine-operators.js";

export interface IntegerType {
  readonly kind: "integer";
  readonly name: string;
  readonly size: 1 | 2 | 4 | 8;
  readonly signed: boolean;
  readonly access: MemoryAccess;
  /** Of two types of one size, the result of an operation has the higher one. */
  readonly rank: number;
}
export interface FloatingType {
  readonly kind: "floating";
  readonly name: string;
  readonly size: 4 | 8;
  readonly access: MemoryAccess;
}
export interface VoidType {
  readonly kind: "void";
}
export interface PointerType {
  readonly kind: "pointer";
  readonly to: CType;
}
export interface ArrayType {
  readonly kind: "array";
  readonly of: CType;
  /** Undefined until an initializer gives it. */
  readonly length: number | undefined;
}
export interface Member {
  /** Undefined for a struct without a name, whose members count as those of the struct around it. */
  readonly name: string | undefined;
  readonly type: CType;
  readonly offset: number;
  /** Of a union: the other members lie there too. */
  readonly shared: boolean;
}
export interface StructType {
  readonly kind: "struct";
  readonly name: string;
  /** Undefined until the struct is defined. */
  members: readonly Member[] | undefined;
  size: number;
  alignment: number;
}
export interface FunctionType {
  readonly kind: "function";
  readonly returns: CType;
  readonly parameters: readonly CType[];
  readonly variadic: boolean;
}
export type ArithmeticType = IntegerType | FloatingType;
export type ScalarType = ArithmeticType | PointerType;
export type CType = ScalarType | VoidType | ArrayType | StructType | FunctionType;

const integer = (name: string, access: MemoryAccess, size: IntegerType["size"], rank: number): IntegerType => ({
  kind: "integer",
  name,
  size,
  signed: !name.startsWith("unsigned") && name !== "_Bool",
  access,
  rank,
});

export const BOOL = integer("_Bool", "uint8", 1, 0);
export const CHAR = integer("char", "int8", 1, 1);
export const SIGNED_CHAR = integer("signed char", "int8", 1, 1);
export const UNSIGNED_CHAR = integer("unsigned char", "uint8", 1, 1);
export const SHORT = integer("short", "int16", 2, 2);
export const UNSIGNED_SHORT = integer("unsigned short", "uint16", 2, 2);
export const INT = integer("int", "int32", 4, 3);
export const UNSIGNED = integer("unsigned int", "int32", 4, 3);
export const LONG = integer("long", "int32", 4, 4);
export const UNSIGNED_LONG = integer("unsigned long", "int32", 4, 4);
export const LONG_LONG = integer("long long", "int64", 8, 5);
export const UNSIGNED_LONG_LONG = integer("unsigned long long", "int64", 8, 5);
export const FLOAT: FloatingType = { kind: "floating", name: "float", size: 4, access: "float32" };
export const DOUBLE: FloatingType = { kind: "floating", name: "double", size: 8, access: "float64" };
export const VOID: VoidType = { kind: "void" };
/** The type of `sizeof`. */
export const SIZE = UNSIGNED_LONG;

export const pointerTo = (to: CType): PointerType => ({ kind: "pointer", to });
export const TEXT = pointerTo(CHAR);

export const isArithmetic = (type: CType): type is ArithmeticType =>
  type.kind === "integer" || type.kind === "floating";
export const isScalar = (type: CType): type is ScalarType => isArithmetic(type) || type.kind === "pointer";

/** The type of a value of `type` that is used: an array is the address of its first element. */
export const decayed = (type: CType): CType => (type.kind === "array" ? pointerTo(type.of) : type);

export function describe(type: CType): string {
  switch (type.kind) {
    case "integer":
    case "floating":
      return type.name;
    case "struct":
      return type.name;
    case "pointer":
      return `${describe(type.to)}*`;
    case "array":
      return `${describe(type.of)}[${type.length ?? ""}]`;
    case "function":
      return `a function that returns ${describe(type.returns)}`;
    case "void":
      return "void";
  }
}

/** Undefined for a type whose size is not known. */
export function sizeOf(type: CType): number | undefined {
  switch (type.kind) {
    case "integer":
    case "floating":
      return type.size;
    case "pointer":
      return 4;
    case "array":
      return type.length === undefined ? undefined : type.length * (sizeOf(type.of) ?? NaN);
    case "struct":
      return type.members && type.size;
    default:
      return undefined;
  }
}

export function alignmentOf(type: CType): number {
  if (type.kind === "array") return alignmentOf(type.of);
  return type.kind === "struct" ? type.alignment : (sizeOf(type) ?? 1);
}

export const alignedTo = (alignment: number, offset: number): number => Math.ceil(offset / alignment) * alignment;

export const accessOf = (type: ScalarType): MemoryAccess => (type.kind === "pointer" ? "int32" : type.access);

/** The kind of the IR value. An integer of fewer than 32 bits is kept with the bits above that its own type gives it. */
export function kindOf(type: ScalarType): NumberKind {
  if (type.kind === "floating") return type.size === 4 ? "f32" : "f64";
  return type.kind === "integer" && type.size === 8 ? "i64" : "i32";
}

export const isUnsigned = (type: ScalarType): boolean =>
  type.kind === "pointer" || (type.kind === "integer" && !type.signed);

/** The type in which C calculates with one operand of `type`. */
export const promoted = (type: ArithmeticType): ArithmeticType =>
  type.kind === "integer" && type.size < INT.size ? INT : type;

const UNSIGNED_OF: ReadonlyMap<ArithmeticType, IntegerType> = new Map([
  [INT, UNSIGNED],
  [LONG, UNSIGNED_LONG],
  [LONG_LONG, UNSIGNED_LONG_LONG],
]);

/** The type in which C calculates with two operands. */
export function commonType(one: ArithmeticType, other: ArithmeticType): ArithmeticType {
  const [a, b] = [promoted(one), promoted(other)];
  if (a.kind === "floating" || b.kind === "floating") return a === DOUBLE || b === DOUBLE ? DOUBLE : FLOAT;
  const [high, low] = a.rank >= b.rank ? [a, b] : [b, a];
  return high.signed && !low.signed && low.size === high.size ? UNSIGNED_OF.get(high)! : high;
}

export type FoundMember = Omit<Member, "name">;

export function memberOf(struct: StructType, name: string): FoundMember | undefined {
  for (const { name: own, type, offset, shared } of struct.members ?? []) {
    if (own === name) return { type, offset, shared };
    const inner = own === undefined && type.kind === "struct" ? memberOf(type, name) : undefined;
    if (inner) return { type: inner.type, offset: offset + inner.offset, shared: shared || inner.shared };
  }
  return undefined;
}

/** Gives a struct its members; those of a union all begin at its start. */
export function defineStruct(
  struct: StructType,
  members: readonly Pick<Member, "name" | "type">[],
  isUnion: boolean,
): void {
  let end = 0;
  let alignment = 1;
  struct.members = members.map(({ name, type }) => {
    const own = alignmentOf(type);
    const offset = isUnion ? 0 : alignedTo(own, end);
    end = Math.max(end, offset + sizeOf(type)!);
    alignment = Math.max(alignment, own);
    return { name, type, offset, shared: isUnion };
  });
  struct.alignment = alignment;
  struct.size = alignedTo(alignment, end);
}
