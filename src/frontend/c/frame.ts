// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Which variables of a function lie in memory, where a pointer can reach them, and where in its frame. */
import { initializerOf } from "./initializers.js";
import type { FunctionDefinition, Variable } from "./syntax.js";
import { nodesOf } from "./syntax-walk.js";
import { alignedTo, alignmentOf, type CType, isScalar, sizeOf } from "./types.js";

/** The stack pointer is a multiple of it. */
const STACK_ALIGNMENT = 16;
/** Each of the arguments of a function that takes any number of them has this many bytes. */
export const ARGUMENT_SIZE = 8;

/** The arguments of the calls that take any number of them are at its start. */
export interface Frame {
  readonly size: number;
  /** The offsets of the variables that are not in the locals of the IR function. */
  readonly offsets: ReadonlyMap<Variable, number>;
  /** Those that keep the value they begin with, and so need no local. */
  readonly settled: ReadonlySet<Variable>;
}

/** `namedParameters`: how many parameters a function has before its `...`; undefined for one that has none. */
export function frameOf(
  { parameters, body }: FunctionDefinition,
  namedParameters: (name: string) => number | undefined,
): Frame {
  const variables: Variable[] = [...parameters];
  const begun = new Set(parameters);
  /** The names that are written to somewhere in the function. */
  const written = new Set<string>();
  /** The names that `&` is applied to somewhere in the function. */
  const addressed = new Set<string>();
  let mostArguments = 0;
  for (const node of nodesOf(body!))
    switch (node.kind) {
      case "declaration":
        variables.push(...node.variables);
        for (const variable of node.variables) if (beginsAlone(variable)) begun.add(variable);
        break;
      case "switch":
        // The other clauses see a variable of this one, and may run without its beginning.
        for (const statement of node.clauses.flatMap(({ body }) => body))
          if (statement.kind === "declaration") statement.variables.forEach(({ name }) => written.add(name));
        break;
      case "assign":
      case "step":
        if (node.target.kind === "name") written.add(node.target.name);
        break;
      case "unary":
        if (node.operator === "&" && node.value.kind === "name") addressed.add(node.value.name);
        break;
      case "call": {
        const named = node.callee.kind === "name" ? namedParameters(node.callee.name) : undefined;
        if (named !== undefined) mostArguments = Math.max(mostArguments, node.arguments.length - named);
      }
    }
  let size = mostArguments * ARGUMENT_SIZE;
  const offsets = new Map<Variable, number>();
  const settled = new Set<Variable>();
  for (const variable of variables) {
    if (variable.storage !== "automatic") continue;
    if (isScalar(variable.type) && !addressed.has(variable.name)) {
      if (begun.has(variable) && !written.has(variable.name)) settled.add(variable);
      continue;
    }
    const type = completeType(variable);
    const offset = alignedTo(alignmentOf(type), size);
    offsets.set(variable, offset);
    size = offset + (sizeOf(type) ?? 0);
  }
  return { size: alignedTo(STACK_ALIGNMENT, size), offsets, settled };
}

/** Whether the variable has a value from its declaration on. `T *p = malloc(sizeof *p)` names it before that. */
const beginsAlone = ({ name, initializer }: Variable): boolean =>
  !!initializer && !nodesOf([initializer]).some((node) => node.kind === "name" && node.name === name);

/** The type with the length that the initializer gives an array. */
export const completeType = ({ type, initializer }: Variable): CType =>
  initializer ? initializerOf(type, initializer).type : type;
