// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8537) The function literals that can be put in place of their call: given directly to a method of a number vector
 * (`arrays/vector-methods.ts`), and written so that the body means the same as code of the function around it. Whether
 * the receiver is such a vector is a question of the proof (`dynamic/source-number-vectors.ts`), which reads the body of
 * a callback put in place as part of that function.
 */
import { identifierWritesOf } from "../../shared/binding-writes.js";
import { hasUseStrictPrologue } from "../../shared/is-strict-function.js";
import { forEachChild, ts } from "../../ts-api.js";
import type { Slot } from "../classes/proven-array-slots.js";
import type { IrValueId } from "../core/nodes.js";
import { type VectorCallback, type VectorMethodCall, vectorMethodCall } from "../arrays/vector-methods.js";

type FunctionLiteral = ts.ArrowFunction | ts.FunctionExpression;

export interface InPlaceCall extends VectorMethodCall {
  readonly callback: FunctionLiteral;
  readonly parameterNames: readonly string[];
  /** What the method gives the callback and does with its answer. */
  readonly shape: VectorCallback;
}

/** What the caller reads of the answer: its truth as an i32, nothing, or its value, for which it declares a slot. */
export type InPlaceResult = "truth" | "nothing" | (() => Slot);

/** (#10780) Runs the body of the function on `given`. */
export type InPlaceFunction = (given: readonly IrValueId[], returns: InPlaceResult) => IrValueId | null;

/** Which functions are put in place of their call: such a one captures nothing, and its code runs where it stands. */
export interface InPlaceResolver {
  readonly numberVectors?: { readonly isInPlace: (fn: ts.Node) => boolean };
}

const calls = new WeakMap<ts.Node, InPlaceCall | false>();

/** The call `fn` can be put in place of. */
export function inPlaceCall(fn: ts.Node): InPlaceCall | undefined {
  let call = calls.get(fn);
  if (call === undefined) calls.set(fn, (call = inPlaceCallOf(fn) ?? false));
  return call || undefined;
}

function inPlaceCallOf(fn: ts.Node): InPlaceCall | undefined {
  if (!ts.isArrowFunction(fn) && !ts.isFunctionExpression(fn)) return undefined;
  const called = vectorMethodCall(fn.parent);
  const shape = called?.method.arguments[0];
  if (!called || typeof shape !== "object" || called.call.arguments[0] !== fn) return undefined;
  if (!isPlain(fn) || fn.parameters.length > shape.parameters.length) return undefined;
  const parameterNames = fn.parameters.map(({ name }) => (name as ts.Identifier).text);
  return staysTheSame(fn.body, parameterNames) ? { ...called, callback: fn, parameterNames, shape } : undefined;
}

/** Neither async nor a generator, without a name or a strictness of its own, and with parameters that are only names. */
function isPlain(fn: FunctionLiteral): boolean {
  return (
    fn.asteriskToken === undefined &&
    fn.modifiers === undefined &&
    fn.name === undefined &&
    !(ts.isBlock(fn.body) && hasUseStrictPrologue(fn.body.statements)) &&
    fn.parameters.every(
      ({ name, initializer, dotDotDotToken }) => ts.isIdentifier(name) && !initializer && !dotDotDotToken,
    )
  );
}

/** Nothing in `node`, code of the callback, names the call, its receiver or its scope, or writes a parameter. */
function staysTheSame(node: ts.Node, parameterNames: readonly string[]): boolean {
  if (ts.isFunctionLike(node) && inPlaceCall(node) === undefined) return false;
  if (NAMES_THE_CALL.has(node.kind) || ts.isClassLike(node)) return false;
  if (ts.isIdentifier(node) && (node.text === "arguments" || node.text === "eval")) return false;
  if (identifierWritesOf(node).some(({ target }) => parameterNames.includes(target.text))) return false;
  return !forEachChild(node, (child) => !staysTheSame(child, parameterNames));
}

const NAMES_THE_CALL: ReadonlySet<ts.SyntaxKind> = new Set([
  ts.SyntaxKind.ThisKeyword,
  ts.SyntaxKind.SuperKeyword,
  ts.SyntaxKind.MetaProperty,
  // Its names may be the properties of an object.
  ts.SyntaxKind.WithStatement,
]);
