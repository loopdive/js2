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
import { changedName, deepMap, mapParts, nodesOf, type SyntaxNode } from "./syntax-walk.js";
import { type ArrayType, isScalar } from "./types.js";

/** So many numbers fit in the registers, and so many times a loop is written out. */
const MOST_ELEMENTS = 16;

type SmallArray = Variable & { readonly type: ArrayType & { readonly length: number } };
type Arrays = ReadonlyMap<string, SmallArray>;
type Element = Extract<Expression, { kind: "index" }> & { readonly base: { readonly kind: "name" } };

export function spreadArrays(definition: FunctionDefinition): FunctionDefinition {
  const { arrays, constants } = knownNames(definition);
  while (arrays.size > 0) {
    const body = writtenOut(definition.body!, arrays, constants);
    const kept = stayInMemory(body, arrays, constants);
    if (kept.size === 0) return { ...definition, body: withElements(body, arrays, constants) };
    for (const name of kept) arrays.delete(name);
  }
  return definition;
}

/** The small arrays and the numbers that never change, whose names mean nothing else in the function. */
function knownNames({ parameters, body }: FunctionDefinition) {
  const variables = [...parameters];
  const changed = new Set<string | undefined>();
  for (const node of nodesOf(body!)) {
    changed.add(changedName(node));
    if (node.kind === "declaration") variables.push(...node.variables);
  }
  const numbers = new Map<string, Constant>();
  const arrays = new Map<string, SmallArray>();
  for (const variable of variables) {
    const { name, type, initializer, storage, position } = variable;
    if (storage !== "automatic" || variables.some((other) => other !== variable && other.name === name)) continue;
    if (isSmallArray(variable)) arrays.set(name, variable);
    if (type.kind !== "integer" || !initializer || initializer.kind === "list" || changed.has(name)) continue;
    const number = constantOf({ kind: "cast", type, value: initializer, position });
    if (number) numbers.set(name, number);
  }
  return { arrays, constants: (name: string) => numbers.get(name) };
}

const isSmallArray = (variable: Variable): variable is SmallArray =>
  variable.type.kind === "array" &&
  isScalar(variable.type.of) &&
  (variable.type.length ?? Infinity) <= MOST_ELEMENTS &&
  !variable.initializer;

const isElement = (node: SyntaxNode, arrays: Arrays): node is Element =>
  node.kind === "index" && node.base.kind === "name" && arrays.has(node.base.name);

/** Writes out the loops that count through one of the arrays. */
function writtenOut(statements: readonly Statement[], arrays: Arrays, constants: NamedConstants): Statement[] {
  const map = deepMap((node, { statement }) => {
    const counter = node.kind === "for" ? counterOf(node)?.name : undefined;
    if (node.kind !== "for" || !counter) return undefined;
    const isCounted = (part: SyntaxNode): boolean =>
      isElement(part, arrays) && nodesOf([part.index]).some((inner) => inner.kind === "name" && inner.name === counter);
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
  const count = (name: string, by: number): unknown => mentions.set(name, (mentions.get(name) ?? 0) + by);
  for (const node of nodesOf(body))
    if (node.kind === "name" && arrays.has(node.name)) count(node.name, 1);
    else if (isElement(node, arrays) && elementOf(node, arrays.get(node.base.name)!, constants) !== undefined)
      count(node.base.name, -1);
  return new Set([...mentions].filter(([, others]) => others > 0).map(([name]) => name));
}

function withElements(body: readonly Statement[], arrays: Arrays, constants: NamedConstants): Statement[] {
  /** No name of C has a bracket. */
  const nameOf = (array: string, element: number): string => `${array}[${element}]`;
  const elements = (variable: Variable): readonly Variable[] => {
    const array = arrays.get(variable.name);
    if (!array) return [variable];
    const { name, type } = array;
    return Array.from({ length: type.length }, (_, index) => ({
      ...variable,
      name: nameOf(name, index),
      type: type.of,
    }));
  };
  const map = deepMap((node, parts) => {
    if (node.kind === "declaration") return mapParts({ ...node, variables: node.variables.flatMap(elements) }, parts);
    if (!isElement(node, arrays)) return undefined;
    const { name } = node.base;
    return {
      kind: "name",
      name: nameOf(name, elementOf(node, arrays.get(name)!, constants)!),
      position: node.position,
    };
  });
  return body.map(map.statement);
}
