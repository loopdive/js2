// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9238, #9337) The quantities an expression names: `i + 1`, and products of variables, such as the size
 * `width * height` of a table and the start `y * width` of its row `y`.
 *
 * Products of the same factors are one quantity, in whatever order the program multiplies them. The proof follows no
 * change of a factor: behind it, nothing is known about the product.
 */
import { skipOuterExpressions } from "../../../shared/binding-writes.js";
import { forEachChild, ts } from "../../../ts-api.js";
import { numericLiteralValue } from "../i32-slots.js";
import { isInside } from "../loop-shape.js";
import { numberCompoundBinaryOperator } from "../operand-admissibility.js";
import type { Change } from "./changes.js";
import { type Linear, type Product, type Quantity, ZERO } from "./claims.js";

export type ChangesOf = (quantity: Quantity) => readonly Change[] | undefined;

/** The changes of a product are those of its factors. */
export function changesOfProducts(changesOf: ChangesOf): ChangesOf {
  const known = new Map<Product, readonly Change[] | undefined>();
  const changesOfAll = (factors: readonly Linear[]): readonly Change[] | undefined => {
    const changes = factors.map((factor) => changesOfAny(factor.quantity));
    if (!changes.every((each) => each !== undefined)) return undefined;
    return changes.flat().map(({ node }) => ({ node, kind: "unknown" }));
  };
  const changesOfAny: ChangesOf = (quantity) => {
    if (quantity.kind !== "product") return changesOf(quantity);
    if (!known.has(quantity)) known.set(quantity, changesOfAll(quantity.factors));
    return known.get(quantity);
  };
  return changesOfAny;
}

/** `row * width`, where the row with the number `row` of a table begins. */
export interface TableRow {
  readonly row: ts.Expression;
  readonly width: Linear;
  /** The products of the program that are `width * height`. */
  readonly sizes: readonly { readonly size: Quantity; readonly height: Linear }[];
}

export interface LinearValues {
  /** What the value is, a name before what it stands for (`definitionOf`). */
  readonly linearsOf: (value: ts.Expression) => readonly Linear[];
  /** The rows whose start a product may be, or a name that stands for one. */
  readonly rowsOf: (value: ts.Expression) => readonly TableRow[];
}

/** `code` holds every use of the array whose indexes are asked about. */
export function linearValues(
  code: ts.Node,
  quantityOf: (expression: ts.Expression) => Quantity | undefined,
  changesOf: ChangesOf,
): LinearValues {
  const products: Product[] = [];

  /** What `name` was declared with, if that still has the value it had then wherever the name is read. */
  const definitionOf = (name: ts.Expression): ts.Expression | undefined => {
    const quantity = ts.isIdentifier(name) ? quantityOf(name) : undefined;
    if (quantity?.kind !== "variable" || !ts.isVariableDeclaration(quantity.declaration)) return undefined;
    const { parent: list, initializer, pos } = quantity.declaration;
    if (!initializer || !(list.flags & ts.NodeFlags.BlockScoped) || changesOf(quantity)?.length !== 1) return undefined;
    const statement = ts.isVariableStatement(list.parent) ? list.parent.parent : list.parent;
    const scope = ts.isCaseOrDefaultClause(statement) ? statement.parent : statement;
    const isKept = (node: ts.Node): boolean => {
      const read = ts.isIdentifier(node) && quantityOf(node);
      if (read)
        return changesOf(read)?.some((change) => isInside(change.node, scope) && change.node.pos > pos) === false;
      return !ts.isIdentifier(node) && forEachChild(node, (part) => !isKept(part)) !== true;
    };
    return isKept(initializer) ? initializer : undefined;
  };
  const factorsOf = (value: ts.Expression): readonly ts.Expression[] | undefined => {
    const node = skipOuterExpressions(value);
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.AsteriskToken)
      return [node.left, node.right].flatMap((factor) => factorsOf(factor) ?? [factor]);
    const definition = definitionOf(node);
    return definition && factorsOf(definition);
  };

  /** Equal products are one object. */
  const productOf = (factors: readonly Linear[]): Linear => {
    if (factors.length === 1) return factors[0]!;
    let quantity = products.find((other) => without(other.factors, factors)?.length === 0);
    if (!quantity) products.push((quantity = { kind: "product", factors }));
    return { quantity, offset: 0 };
  };
  const linearsOf = (value: ts.Expression): readonly Linear[] => {
    const node = skipOuterExpressions(value);
    const literal = numericLiteralValue(node);
    if (literal !== undefined) return Number.isSafeInteger(literal) ? [{ quantity: ZERO, offset: literal }] : [];
    const quantity = quantityOf(node);
    if (quantity) {
      const definition = definitionOf(node);
      return [{ quantity, offset: 0 }, ...(definition ? linearsOf(definition) : [])];
    }
    const shifted = withoutOffset(node);
    if (shifted) return linearsOf(shifted.value).map((part) => ({ ...part, offset: part.offset + shifted.offset }));
    const product = productOfAll(factorsOf(node) ?? []);
    return product ? [product] : [];
  };
  /** Names of the same thing are one factor: the last of them is what they all stand for. */
  const productOfAll = (values: readonly ts.Expression[]): Linear | undefined => {
    const factors = values.map((value) => linearsOf(value).at(-1));
    return values.length > 0 && factors.every((factor) => factor !== undefined) ? productOf(factors) : undefined;
  };

  let areAllFound = false;
  const findProducts = (node: ts.Node): void => {
    if (ts.isBinaryExpression(node)) linearsOf(node);
    forEachChild(node, findProducts);
  };
  const sizesOf = (width: Linear): TableRow["sizes"] => {
    if (!areAllFound) findProducts(code);
    areAllFound = true;
    const factors = width.quantity.kind === "product" && width.offset === 0 ? width.quantity.factors : [width];
    return [...products].flatMap((size) => {
      const others = without(size.factors, factors);
      return others && others.length > 0 ? [{ size, height: productOf(others) }] : [];
    });
  };
  const rowsOf = (value: ts.Expression): readonly TableRow[] =>
    (factorsOf(value) ?? []).flatMap((row, at, factors) => {
      const width = productOfAll(factors.filter((_, other) => other !== at));
      return width ? [{ row, width, sizes: sizesOf(width) }] : [];
    });
  return { linearsOf, rowsOf };
}

/** `factors` but for `taken`, if it has all of those. */
function without(factors: readonly Linear[], taken: readonly Linear[]): readonly Linear[] | undefined {
  const others = [...factors];
  for (const { quantity, offset } of taken) {
    const at = others.findIndex((factor) => factor.quantity === quantity && factor.offset === offset);
    if (at < 0) return undefined;
    others.splice(at, 1);
  }
  return others;
}

/** `v += w` has the value `v + w`. */
export const operatorOf = ({ operatorToken: { kind } }: ts.BinaryExpression): ts.SyntaxKind =>
  numberCompoundBinaryOperator(kind) ?? kind;

/** The other operand of a sum or difference with an integer literal, and what is added to it. */
export function withoutOffset(
  node: ts.Expression,
): { readonly value: ts.Expression; readonly offset: number } | undefined {
  if (!ts.isBinaryExpression(node)) return undefined;
  const { left, right } = node;
  const isSum = operatorOf(node) === ts.SyntaxKind.PlusToken;
  if (!isSum && operatorOf(node) !== ts.SyntaxKind.MinusToken) return undefined;
  const offset = numericLiteralValue(right);
  if (Number.isSafeInteger(offset)) return { value: left, offset: isSum ? offset! : -offset! };
  const first = isSum ? numericLiteralValue(left) : undefined;
  return Number.isSafeInteger(first) ? { value: right, offset: first! } : undefined;
}
