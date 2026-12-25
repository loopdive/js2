// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Which variables of a function lie in memory, where a pointer can reach them, and where in its frame. */
import { initializerOf } from "./initializers.js";
import type { FunctionDefinition, Initializer, Statement, Variable } from "./syntax.js";
import { STACK_ALIGNMENT } from "../addressed-module.js";
import { alignedTo } from "../machine-code.js";
import { alignmentOf, type CType, isScalar, sizeOf } from "./types.js";

/** Each of the arguments of a function that takes any number of them has this many bytes. */
export const ARGUMENT_SIZE = 8;

/** The arguments of the calls that take any number of them are at its start. */
export interface Frame {
  readonly size: number;
  /** The offsets of the variables that are not in the locals of the IR function. */
  readonly offsets: ReadonlyMap<Variable, number>;
}

/** `namedParameters`: how many parameters a function has before its `...`; undefined for one that has none. */
export function frameOf(
  { parameters, body }: FunctionDefinition,
  namedParameters: (name: string) => number | undefined,
): Frame {
  const variables: Variable[] = [...parameters];
  /** The names that `&` is applied to somewhere in the function. */
  const addressed = new Set<string>();
  let mostArguments = 0;
  for (const node of nodesOf(body!)) {
    if (node.kind === "declaration") variables.push(...node.variables);
    else if (node.kind === "unary" && node.operator === "&" && node.value.kind === "name")
      addressed.add(node.value.name);
    else if (node.kind === "call" && node.callee.kind === "name")
      mostArguments = Math.max(mostArguments, node.arguments.length - (namedParameters(node.callee.name) ?? Infinity));
  }
  let size = mostArguments * ARGUMENT_SIZE;
  const offsets = new Map<Variable, number>();
  for (const variable of variables) {
    if (variable.storage !== "automatic" || (isScalar(variable.type) && !addressed.has(variable.name))) continue;
    const type = completeType(variable);
    const offset = alignedTo(alignmentOf(type), size);
    offsets.set(variable, offset);
    size = offset + (sizeOf(type) ?? 0);
  }
  return { size: alignedTo(STACK_ALIGNMENT, size), offsets };
}

/** The type with the length that the initializer gives an array. */
export const completeType = ({ type, initializer }: Variable): CType =>
  initializer ? initializerOf(type, initializer).type : type;

type SyntaxNode = Statement | Initializer;

function* nodesOf(node: SyntaxNode): Iterable<SyntaxNode> {
  yield node;
  for (const part of partsOf(node)) if (part) yield* nodesOf(part);
}

function partsOf(node: SyntaxNode): readonly (SyntaxNode | undefined)[] {
  switch (node.kind) {
    case "block":
      return node.statements;
    case "declaration":
      return node.variables.map(({ initializer }) => initializer);
    case "list":
      return node.items.map(({ value }) => value);
    case "expression":
    case "return":
    case "unary":
    case "cast":
      return [node.value];
    case "if":
    case "conditional":
      return [node.condition, node.then, node.else];
    case "while":
    case "do":
      return [node.condition, node.body];
    case "for":
      return [node.first, node.condition, node.step, node.body];
    case "switch":
      return [node.value, ...node.clauses.flatMap(({ body }) => body)];
    case "step":
      return [node.target];
    case "binary":
      return [node.left, node.right];
    case "assign":
      return [node.target, node.value];
    case "index":
      return [node.base, node.index];
    case "member":
      return [node.base];
    case "call":
      return node.arguments;
    case "next-argument":
      return [node.list];
    default:
      return [];
  }
}
