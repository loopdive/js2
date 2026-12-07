// #7899 — one type-position predicate. `isTypePosition` (src/shared/binding-writes.ts) answers for every caller;
// `isValueReference` asks it, and the DOM capability scan's own copy is gone. Each row is the identifier `X` in a
// snippet, with the answer TypeScript's erasure gives: a type position reads no binding at run time.
import { describe, expect, it } from "vitest";
import { isTypePosition } from "../src/shared/binding-writes.js";
import { isValueReference } from "../src/shared/intrinsic-prototype-writes.js";
import { ts } from "../src/ts-api.js";

function identifierX(source: string): ts.Identifier {
  const sourceFile = ts.createSourceFile("probe.ts", source, ts.ScriptTarget.Latest, true);
  let found: ts.Identifier | undefined;
  const visit = (node: ts.Node): void => {
    if (!found && ts.isIdentifier(node) && node.text === "X") found = node;
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  if (!found) throw new Error(`no X in ${source}`);
  return found;
}

const TYPE_POSITIONS: readonly (readonly [string, string])[] = [
  ["an annotation", "let a: X;"],
  ["a type alias body", "type T = X;"],
  ["a type alias name", "type X = number;"],
  ["an interface body", "interface I { p: X }"],
  ["an interface name", "interface X {}"],
  ["a type-level typeof", "let a: typeof X;"],
  ["a qualified type-level typeof", "let a: typeof X.y;"],
  ["a call's type argument", "f<X>();"],
  ["an as expression's type", "v as X;"],
  ["a satisfies expression's type", "v satisfies X;"],
  ["a type predicate", "function f(v): v is X { return true; }"],
  ["an implements clause", "class C implements X {}"],
  ["a dotted implements clause", "class C implements X.I {}"],
  ["the right name of a dotted implements clause", "class C implements ns.X {}"],
  ["a dotted interface extends clause", "interface I extends ns.X {}"],
  ["an interface extends clause", "interface I extends X {}"],
  ["a class extends clause's type argument", "class C extends B<X> {}"],
  ["a computed key in a type literal", "let a: { [X]: number };"],
  ["the left of a qualified type name", "let a: X.Y;"],
  ["a type parameter name", "function f<X>() {}"],
  ["a type parameter constraint", "function f<T extends X>() {}"],
  ["a type parameter default", "type T<U = X> = U;"],
  ["a mapped type's constraint", "type M = { [K in X]: 1 };"],
  ["an indexed access type", "type I = Y[X];"],
  ["a function type's parameter", "type F = (a: X) => void;"],
  ["a type-only import", "import type { X } from 'm';"],
  ["a type-only import specifier", "import { type X } from 'm';"],
  ["a type-only export", "export type { X };"],
];

const VALUE_POSITIONS: readonly (readonly [string, string])[] = [
  ["a call argument", "f(X);"],
  ["a member read's object", "X.y;"],
  ["a class extends clause", "class C extends X {}"],
  ["a dotted class extends clause", "class C extends X.Base {}"],
  ["a class expression's extends clause", "const C = class extends X {};"],
  ["an instantiation expression", "const g = X<number>;"],
  ["a dotted instantiation expression", "const g = X.y<number>;"],
  ["an export assignment", "export = X;"],
  ["an enum initializer", "enum E { A = X }"],
  ["a decorator", "@X class C {}"],
  ["an object literal's computed key", "const o = { [X]: 1 };"],
];

/** Member names in a value: not a type position, and not a value reference either (`isValueReference` excludes names). */
const VALUE_MEMBER_NAMES: readonly (readonly [string, string])[] = [
  ["a member name of a value", "o.X;"],
  ["the right name of a dotted instantiation expression", "const g = o.X<number>;"],
];

describe("#7899 isTypePosition", () => {
  it.each(TYPE_POSITIONS)("is true in %s", (_, source) => {
    expect(isTypePosition(identifierX(source))).toBe(true);
  });

  it.each([...VALUE_POSITIONS, ...VALUE_MEMBER_NAMES])("is false in %s", (_, source) => {
    expect(isTypePosition(identifierX(source))).toBe(false);
  });
});

describe("#7899 isValueReference asks isTypePosition", () => {
  it.each(VALUE_POSITIONS)("counts %s as a value reference", (_, source) => {
    expect(isValueReference(identifierX(source))).toBe(true);
  });

  it.each(TYPE_POSITIONS)("does not count %s as a value reference", (_, source) => {
    expect(isValueReference(identifierX(source))).toBe(false);
  });
});
