// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10009) The types js2 gives an answer in without TypeScript's checker: those that its flow finds, and those that a
 * declaration writes (`annotation-types.ts`). They have the form of TypeScript's, which their readers know.
 */
import type { FoundType } from "../shared/found-types.js";
import { ts } from "../ts-api.js";

const { SyntaxKind, TypeFlags } = ts;

/** What a type has besides its flags, where anything. */
interface Parts {
  /** The types of a union. */
  readonly types?: readonly ts.Type[];
  /** What declares the interface that it is. */
  readonly symbol?: ts.Symbol;
  readonly calls?: readonly ts.Signature[];
  readonly constructs?: readonly ts.Signature[];
  /** What a promise resolves to. */
  readonly awaited?: ts.Type;
}

/** A type that tells of no member. */
class OwnType {
  readonly symbol: ts.Symbol;
  readonly types: readonly ts.Type[] | undefined;
  constructor(
    readonly flags: ts.TypeFlags,
    readonly name: string,
    readonly parts: Parts = {},
  ) {
    this.symbol = parts.symbol as ts.Symbol;
    this.types = parts.types;
  }
  readonly getFlags = () => this.flags;
  readonly getSymbol = () => this.parts.symbol;
  readonly getProperties = (): ts.Symbol[] => [];
  readonly getApparentProperties = (): ts.Symbol[] => [];
  readonly getProperty = () => undefined;
  readonly getCallSignatures = (): readonly ts.Signature[] => this.parts.calls ?? [];
  readonly getConstructSignatures = (): readonly ts.Signature[] => this.parts.constructs ?? [];
  readonly getStringIndexType = () => undefined;
  readonly getNumberIndexType = () => undefined;
  readonly getBaseTypes = () => undefined;
  readonly getConstraint = () => undefined;
  readonly getDefault = () => undefined;
  readonly getNonNullableType = (): ts.Type => present(this);
  isUnion(): this is ts.UnionType {
    return this.types !== undefined;
  }
  isIntersection(): this is ts.IntersectionType {
    return false;
  }
  isUnionOrIntersection(): this is ts.UnionOrIntersectionType {
    return this.isUnion();
  }
  isLiteral(): this is ts.LiteralType {
    return false;
  }
  isStringLiteral(): this is ts.StringLiteralType {
    return false;
  }
  isNumberLiteral(): this is ts.NumberLiteralType {
    return false;
  }
  isTypeParameter(): this is ts.TypeParameter {
    return false;
  }
  isClassOrInterface(): this is ts.InterfaceType {
    return false;
  }
  isClass(): this is ts.InterfaceType {
    return false;
  }
  isIndexType(): this is ts.IndexType {
    return false;
  }
}

const type = (flags: ts.TypeFlags, name: string, parts?: Parts): ts.Type => new OwnType(flags, name, parts);

export const ANY = type(TypeFlags.Any, "any");
export const VOID = type(TypeFlags.Void, "void");
export const NEVER = type(TypeFlags.Never, "never");

/** Of a global that the library gives an interface. */
export const LIBRARY_OBJECT = type(TypeFlags.Object, "object");

/** Of a function that no declaration of the program shows: without one, it may take and answer anything. */
const UNSHOWN = {
  parameters: [],
  getParameters: () => [],
  getDeclaration: () => undefined,
  getReturnType: () => ANY,
} as unknown as ts.Signature;

export const FOUND_TYPES: Readonly<Record<FoundType, ts.Type>> = {
  number: type(TypeFlags.Number, "number"),
  string: type(TypeFlags.String, "string"),
  boolean: type(TypeFlags.Boolean, "boolean"),
  bigint: type(TypeFlags.BigInt, "bigint"),
  undefined: type(TypeFlags.Undefined, "undefined"),
  null: type(TypeFlags.Null, "null"),
  function: type(TypeFlags.Object, "Function", { calls: [UNSHOWN] }),
  object: type(TypeFlags.NonPrimitive, "object"),
};

const KEYWORDS: ReadonlyMap<ts.SyntaxKind, ts.Type> = new Map([
  [SyntaxKind.AnyKeyword, ANY],
  [SyntaxKind.VoidKeyword, VOID],
  [SyntaxKind.NumberKeyword, FOUND_TYPES.number],
  [SyntaxKind.StringKeyword, FOUND_TYPES.string],
  [SyntaxKind.BooleanKeyword, FOUND_TYPES.boolean],
]);

/** The type that a keyword names. */
export const keywordType = (annotation: ts.TypeNode): ts.Type | undefined => KEYWORDS.get(annotation.kind);

/** The type that an annotation in the program names. js2's flow finds the arrays (`declared-types.ts`). */
export const writtenType = (annotation: ts.TypeNode): ts.Type => keywordType(annotation) ?? ANY;

export const nameOfType = (value: ts.Type): string => (value as OwnType).name;

/** An object, of which `parts` tells. */
export const objectType = (name: string, parts: Parts): ts.Type => type(TypeFlags.Object, name, parts);

export const promiseOf = (awaited: ts.Type): ts.Type => objectType("Promise", { awaited });

/** The type of a value that has one of the `types`. */
export function unionType(types: readonly ts.Type[]): ts.Type {
  const all = [...new Set(types.flatMap((each) => (each.isUnion() ? each.types : [each])))];
  if (all.includes(ANY)) return ANY;
  if (all.length < 2) return all[0] ?? NEVER;
  return type(TypeFlags.Union, all.map(nameOfType).join(" | "), { types: all });
}

/** `value` without `null` and `undefined`. */
export const present = (value: ts.Type): ts.Type =>
  value.isUnion()
    ? unionType(value.types.filter(({ flags }) => !(flags & (TypeFlags.Null | TypeFlags.Undefined))))
    : value;

export const awaitedType = (value: ts.Type): ts.Type =>
  value.isUnion() ? unionType(value.types.map(awaitedType)) : ((value as OwnType).parts.awaited ?? value);
