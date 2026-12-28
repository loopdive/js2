// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10304) A large object or array literal of constants as one JSON text, which the realm's parser reads where the
 * literal is evaluated. As code, each entry takes hundreds of bytes in one function, and the time and the memory that
 * wasm-opt and clang need grow with the square of a function's length.
 */
import { ts } from "../../ts-api.js";
import { skipOuterExpressions } from "../../shared/binding-writes.js";
import { constantStringValue } from "../../shared/literal-string-value.js";
import { objectLiteralDataPropertyName, setsLiteralPrototype } from "../../shared/property-key-fold.js";
import { numericLiteralValue } from "../analysis/i32-slots.js";
import { irRuntimeFuncRef } from "../callable-bindings.js";
import type { LowerCtx } from "../lowering/ast-context.js";
import { irDynamic, type IrValueId } from "../nodes.js";
import { CONSTANT_LITERAL_HELPER } from "../program/dynamic-realm-calls.js";

type Literal = ts.ObjectLiteralExpression | ts.ArrayLiteralExpression;

/** From this many properties and elements on, a literal is smaller as a text, the parser included. */
const LARGE_LITERAL = 500;

/** The number, truth value or null that `node` spells, minified (`!0`) or not; undefined: something else. */
function constantWord(node: ts.Expression): string | undefined {
  if (node.kind === ts.SyntaxKind.NullKeyword) return "null";
  if (node.kind === ts.SyntaxKind.TrueKeyword) return "true";
  if (node.kind === ts.SyntaxKind.FalseKeyword) return "false";
  if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.ExclamationToken) {
    const operand = numericLiteralValue(node.operand);
    return operand === undefined ? undefined : String(!operand);
  }
  const value = numericLiteralValue(node);
  if (value === undefined || !Number.isFinite(value)) return undefined;
  return Object.is(value, -0) ? "-0" : String(value);
}

/** Writes the text of one literal and counts its properties and elements. */
class ConstantText {
  readonly parts: string[] = [];
  size = 0;

  constructor(private readonly isOrdinary: (literal: Literal) => boolean) {}

  /** Whether `expression` is a constant that JSON has; its text is in `parts` then. */
  add(expression: ts.Expression): boolean {
    const node = skipOuterExpressions(expression);
    if (ts.isObjectLiteralExpression(node))
      return this.isOrdinary(node) && this.#list("{", "}", node.properties, (each) => this.#property(each));
    if (ts.isArrayLiteralExpression(node))
      return this.isOrdinary(node) && this.#list("[", "]", node.elements, (each) => this.add(each));
    const string = constantStringValue(node);
    const text = string === undefined ? constantWord(node) : JSON.stringify(string);
    if (text !== undefined) this.parts.push(text);
    return text !== undefined;
  }

  #list<T>(open: string, close: string, entries: readonly T[], add: (entry: T) => boolean): boolean {
    this.size += entries.length;
    this.parts.push(open);
    const isConstant = entries.every((entry, index) => {
      if (index > 0) this.parts.push(",");
      return add(entry);
    });
    this.parts.push(close);
    return isConstant;
  }

  #property(property: ts.ObjectLiteralElementLike): boolean {
    if (!ts.isPropertyAssignment(property)) return false;
    const name = objectLiteralDataPropertyName(property.name);
    const setsPrototype: boolean = setsLiteralPrototype(property);
    if (name === null || setsPrototype) return false;
    this.parts.push(JSON.stringify(name), ":");
    return this.add(property.initializer);
  }
}

/** The value of `literal` made from its text, where it is large, holds only constants and the realm owns all of it. */
export function lowerConstantLiteral(
  literal: Literal,
  { builder, resolver }: Pick<LowerCtx, "builder" | "resolver">,
): IrValueId | undefined {
  const text = new ConstantText(
    (part) => resolver?.preparedRealmLiteral?.(part) === true && resolver.sealedSites?.hasLayout(part) !== true,
  );
  if (!text.add(literal) || text.size < LARGE_LITERAL) return undefined;
  const operand = builder.emitStringConst(text.parts.join(""));
  return builder.emitCall(irRuntimeFuncRef(CONSTANT_LITERAL_HELPER), [operand], irDynamic())!;
}
