// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Makes a variable of every element of a small array whose indexes are all known, and writes out the loops that count
 * through it:
 *
 *     float r[2]; for (int k = 0; k < 2; k++) r[k] += a[i + k];
 *     →   float r0, r1; r0 += a[i + 0]; r1 += a[i + 1];
 *
 * Kernels keep the sums of several rows in such an array. In memory each addition is a read and a write, because the
 * other pointers of the loop could point there.
 */
import { type Constant, constantOf, type NamedConstants } from "./constants.js";
import { counterOf, passesOf } from "./counted-loops.js";
import type { Expression, FunctionDefinition, Statement, Variable } from "./syntax.js";
import { changedLocal, deepMap, mapParts, nodesOf, type SyntaxNode } from "./syntax-walk.js";
import { type ArrayType, isScalar } from "./types.js";

/** So many numbers fit in the registers, and so many times a loop is written out. */
const MOST_ELEMENTS = 16;

type SmallArray = Variable & { readonly type: ArrayType & { readonly length: number } };
/** By `local`. */
type Arrays = ReadonlyMap<string, SmallArray>;
type Element = Extract<Expression, { kind: "index" }> & { readonly base: { readonly local: string } };

export function spreadArrays(definition: FunctionDefinition): FunctionDefinition {
  const { arrays, constants } = knownNames(definition);
  while (arrays.size > 0) {
    const body = writtenOut(definition.body!, arrays, constants);
    const kept = stayInMemory(body, arrays, constants);
    if (kept.size === 0) return { ...definition, body: withElements(body, arrays, constants) };
    for (const local of kept) arrays.delete(local);
  }
  return definition;
}

/** The small arrays of the function, and its numbers that never change. */
function knownNames({ body }: FunctionDefinition) {
  const nodes = nodesOf(body!);
  const changed = new Set(nodes.map(changedLocal));
  const numbers = new Map<string | undefined, Constant>();
  const arrays = new Map<string, SmallArray>();
  for (const variable of nodes.flatMap((node) => (node.kind === "declaration" ? node.variables : []))) {
    const { local, type, initializer, storage, position } = variable;
    if (storage !== "automatic") continue;
    if (isSmallArray(variable)) arrays.set(local!, variable);
    if (type.kind !== "integer" || !initializer || initializer.kind === "list" || changed.has(local)) continue;
    const number = constantOf({ kind: "cast", type, value: initializer, position });
    if (number) numbers.set(local, number);
  }
  const constants: NamedConstants = ({ local }) => numbers.get(local);
  return { arrays, constants };
}

const isSmallArray = (variable: Variable): variable is SmallArray =>
  variable.type.kind === "array" &&
  isScalar(variable.type.of) &&
  (variable.type.length ?? Infinity) <= MOST_ELEMENTS &&
  !variable.initializer;

const isElement = (node: SyntaxNode, arrays: Arrays): node is Element =>
  node.kind === "index" && node.base.kind === "name" && arrays.has(node.base.local ?? "");

/** Writes out the loops that count through one of the arrays. */
function writtenOut(statements: readonly Statement[], arrays: Arrays, constants: NamedConstants): Statement[] {
  const map = deepMap((node, { statement }) => {
    const counter = node.kind === "for" ? counterOf(node)?.local : undefined;
    if (node.kind !== "for" || !counter) return undefined;
    const isCounted = (part: SyntaxNode): boolean =>
      isElement(part, arrays) &&
      nodesOf([part.index]).some((inner) => inner.kind === "name" && inner.local === counter);
    const passes = nodesOf([node.body]).some(isCounted) ? passesOf(node, MOST_ELEMENTS, constants) : undefined;
    return passes && { kind: "block", statements: passes.map(statement), position: node.position };
  });
  return statements.map(map.statement);
}

/** The element that the index names, if it is known and the array has it. */
function elementOf({ index }: Element, { type }: SmallArray, constants: NamedConstants): number | undefined {
  const number = Number(constantOf(index, constants)?.value ?? NaN);
  return number >= 0 && number < type.length ? number : undefined;
}

/** The arrays that are more than the elements that known indexes name. */
function stayInMemory(body: readonly Statement[], arrays: Arrays, constants: NamedConstants): ReadonlySet<string> {
  const mentions = new Map<string, number>();
  const count = (local: string, by: number): unknown => mentions.set(local, (mentions.get(local) ?? 0) + by);
  for (const node of nodesOf(body))
    if (node.kind === "name" && arrays.has(node.local ?? "")) count(node.local!, 1);
    else if (isElement(node, arrays) && elementOf(node, arrays.get(node.base.local)!, constants) !== undefined)
      count(node.base.local, -1);
  return new Set([...mentions].filter(([, others]) => others > 0).map(([local]) => local));
}

function withElements(body: readonly Statement[], arrays: Arrays, constants: NamedConstants): Statement[] {
  const nameOf = ({ name, local }: Variable, element: number) => ({
    name: `${name}[${element}]`,
    local: `${local}[${element}]`,
  });
  const elements = (variable: Variable): readonly Variable[] => {
    const array = arrays.get(variable.local!);
    if (!array) return [variable];
    const { type } = array;
    return Array.from({ length: type.length }, (_, index) => ({
      ...variable,
      ...nameOf(variable, index),
      type: type.of,
    }));
  };
  const map = deepMap((node, parts) => {
    if (node.kind === "declaration") return mapParts({ ...node, variables: node.variables.flatMap(elements) }, parts);
    if (!isElement(node, arrays)) return undefined;
    const array = arrays.get(node.base.local)!;
    return { kind: "name", ...nameOf(array, elementOf(node, array, constants)!), position: node.position };
  });
  return body.map(map.statement);
}
