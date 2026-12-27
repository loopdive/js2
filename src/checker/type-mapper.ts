// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { ts } from "../ts-api.js";

/** Types with built-in wasm GC handling that should NOT be treated as extern classes */
const BUILTIN_TYPES = new Set([
  "Array",
  "Number",
  "Boolean",
  "String",
  "Object",
  "Function",
  "Symbol",
  "BigInt",
  "Int8Array",
  "Uint8Array",
  "Uint8ClampedArray",
  "Int16Array",
  "Uint16Array",
  "Int32Array",
  "Uint32Array",
  "Float16Array",
  "Float32Array",
  "Float64Array",
  "ArrayBuffer",
  "DataView",
  "Date",
  "JSON",
  "Math",
  "Promise",
  "Generator",
  "Iterator",
  "IterableIterator",
  "Iterable",
  "IteratorResult",
  "IteratorYieldResult",
  "IteratorReturnResult",
]);

/** Check if a type is an externally declared class (declare class / declare var with constructor) */
export function isExternalDeclaredClass(type: ts.Type, checker?: ts.TypeChecker): boolean {
  const symbol = type.getSymbol();
  if (!symbol) return false;
  const decls = symbol.getDeclarations();
  if (!decls || decls.length === 0) return false;
  const symName = symbol.getName();
  if (
    decls.some(
      (d) =>
        // declare class Foo { ... }
        (ts.isClassDeclaration(d) && isDeclareContext(d)) ||
        // declare var Foo: { prototype: Foo; new(): Foo }  (lib.dom.d.ts pattern)
        (ts.isVariableDeclaration(d) && isDeclareVarWithConstructor(d)) ||
        // declare var Date: DateConstructor  (TypeReferenceNode pattern, skip builtins)
        (ts.isVariableDeclaration(d) &&
          checker &&
          !BUILTIN_TYPES.has(symName) &&
          isDeclareVarWithTypeRefConstructor(d, checker)),
    )
  )
    return true;

  return false;
}

function isDeclareVarWithConstructor(d: ts.VariableDeclaration): boolean {
  const stmt = d.parent?.parent;
  if (!stmt || !ts.isVariableStatement(stmt)) return false;
  if (!isDeclareContext(stmt)) return false;
  if (!d.type || !ts.isTypeLiteralNode(d.type)) return false;
  return d.type.members.some((m) => ts.isConstructSignatureDeclaration(m));
}

/** Check declare var with TypeReferenceNode type that has construct signatures (e.g. declare var Date: DateConstructor) */
function isDeclareVarWithTypeRefConstructor(d: ts.VariableDeclaration, checker: ts.TypeChecker): boolean {
  const stmt = d.parent?.parent;
  if (!stmt || !ts.isVariableStatement(stmt)) return false;
  if (!isDeclareContext(stmt)) return false;
  if (!d.type || !ts.isTypeReferenceNode(d.type)) return false;
  const refType = checker.getTypeAtLocation(d.type);
  return refType.getConstructSignatures().length > 0;
}

function isDeclareContext(node: ts.Node): boolean {
  if (ts.canHaveModifiers(node)) {
    const mods = ts.getModifiers(node);
    if (mods?.some((m) => m.kind === ts.SyntaxKind.DeclareKeyword)) return true;
  }
  // Check if inside a declare namespace/module
  // ClassDecl → ModuleBlock → ModuleDeclaration, so walk up
  if (node.parent) {
    if (ts.isModuleDeclaration(node.parent)) {
      return isDeclareContext(node.parent);
    }
    if (ts.isModuleBlock(node.parent)) {
      return isDeclareContext(node.parent.parent);
    }
  }
  // Top-level declarations in `.d.ts` files are implicitly ambient (#1287).
  // Without this, `export class Foo { children: Foo[] }` in a `.d.ts` would
  // be classified as a regular user class by `isExternalDeclaredClass` →
  // `ensureStructForType` registers a WasmGC struct with a self-referencing
  // field, producing a forward-reference heap type that fails Wasm validation.
  const sf = node.getSourceFile();
  if (sf && sf.isDeclarationFile) return true;
  return false;
}

/** Check if a ts.Type represents bigint */
export function isBigIntType(type: ts.Type): boolean {
  return (type.flags & ts.TypeFlags.BigInt) !== 0 || (type.flags & ts.TypeFlags.BigIntLiteral) !== 0;
}

/** (#7525) Is this static type a bigint, or a union with a bigint member? */
export function typeHasBigIntMember(type: ts.Type): boolean {
  return type.isUnion() ? type.types.some(isBigIntType) : isBigIntType(type);
}

/** Check if a ts.Type represents number */
export function isNumberType(type: ts.Type): boolean {
  return (type.flags & ts.TypeFlags.Number) !== 0 || (type.flags & ts.TypeFlags.NumberLiteral) !== 0;
}

export type NullablePrimitiveKind = "number" | "boolean" | "string" | "bigint";

export interface NullablePrimitiveInfo {
  primitiveKind: NullablePrimitiveKind;
  hasNull: boolean;
  hasUndefined: boolean;
}

function primitiveKindOfType(type: ts.Type): NullablePrimitiveKind | null {
  if (isNumberType(type)) return "number";
  if (isBooleanType(type)) return "boolean";
  if (isStringType(type)) return "string";
  if (isBigIntType(type)) return "bigint";
  return null;
}

/** Check if a type is a nullable primitive sentinel, e.g. number | null or boolean | undefined. */
export function getNullablePrimitiveInfo(type: ts.Type): NullablePrimitiveInfo | null {
  if (!type.isUnion()) return null;
  let hasNull = false;
  let hasUndefined = false;
  const nonNullTypes: ts.Type[] = [];
  for (const part of type.types) {
    if (part.flags & ts.TypeFlags.Null) {
      hasNull = true;
      continue;
    }
    if (part.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Void)) {
      hasUndefined = true;
      continue;
    }
    nonNullTypes.push(part);
  }
  if (!hasNull && !hasUndefined) return null;
  if (nonNullTypes.length === 0) return null;
  const firstKind = primitiveKindOfType(nonNullTypes[0]!);
  if (!firstKind) return null;
  if (!nonNullTypes.every((part) => primitiveKindOfType(part) === firstKind)) return null;
  return { primitiveKind: firstKind, hasNull, hasUndefined };
}

/** Check if a ts.Type represents boolean */
export function isBooleanType(type: ts.Type): boolean {
  return (type.flags & ts.TypeFlags.Boolean) !== 0 || (type.flags & ts.TypeFlags.BooleanLiteral) !== 0;
}

/** Check if a ts.Type represents string (including String wrapper object) */
export function isStringType(type: ts.Type): boolean {
  if ((type.flags & ts.TypeFlags.StringLike) !== 0) {
    return true;
  }
  // (#4607) A UNION whose every constituent is a string literal is a string —
  // and `typeof x` is exactly that shape: TS types it as the 8-member union
  // `"string" | "number" | … | "function"`. Without this the predicate answers
  // `false` for every `typeof` result, so `(typeof u).length` misses the
  // string-`length` arm and falls through to the dynamic member-get, which in
  // native-string mode reads a vec `$length` field off a `$AnyString` and
  // answers `NaN`. `mapTsTypeToWasm` already lowers such a union to exactly the
  // same ValType as a plain `string` (every constituent maps to `externref`, so
  // the all-same-kind arm returns `externref`), so recognizing it here does not
  // introduce a type/carrier disagreement anywhere.
  if (isStringLiteralUnion(type)) return true;
  // Also recognize the String wrapper object type (e.g. from `new String("x")`)
  if ((type.flags & ts.TypeFlags.Object) !== 0) {
    const sym = type.getSymbol();
    if (sym && sym.name === "String") return true;
  }
  return false;
}

/**
 * (#4607) True for a union type whose constituents are ALL string/string-literal
 * types (e.g. `"a" | "b"`, or the `typeof` operator's own 8-member union).
 * Deliberately strict: one non-string constituent (`"a" | 0`, `string | null`)
 * makes it false, so the heterogeneous-union carriers are untouched.
 */
function isStringLiteralUnion(type: ts.Type): boolean {
  if (!type.isUnion()) return false;
  if (type.types.length === 0) return false;
  return type.types.every((part) => (part.flags & ts.TypeFlags.StringLike) !== 0);
}
