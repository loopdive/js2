// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Which variables of a function lie in memory, where a pointer can reach them, and where in its frame. */
import { initializerOf } from "./initializers.js";
import { STACK_ALIGNMENT } from "@loopdive/js2-core/frontend/addressed-module.js";
import { alignedTo } from "@loopdive/js2-core/frontend/machine-code.js";
import type { FunctionDefinition, Variable } from "./syntax.js";
import { changedLocal, nodesOf } from "./syntax-walk.js";
import { alignmentOf, type CType, type FunctionType, isScalar, sizeOf } from "./types.js";

/** Each of the arguments of a function that takes any number of them has this many bytes. */
export const ARGUMENT_SIZE = 8;

/** The arguments of the calls that take any number of them are at its start. */
export interface Frame {
  readonly bytes: { kind: "i32"; value: number };
  readonly mayReturnStruct: boolean;
  readonly hoisted: readonly Variable[];
  /** The offsets of the variables that are not in the locals of the IR function. */
  readonly offsets: ReadonlyMap<Variable, number>;
  /** Those that keep the value they begin with, and so need no local. */
  readonly settled: ReadonlySet<Variable>;
}

/** A jump may enter a scope past declarations. Allocate those locals before dispatch. */
export function frameOf(
  { parameters, body }: FunctionDefinition,
  signature: (name: string) => FunctionType | undefined,
  jumps: boolean,
): Frame {
  const variables: Variable[] = [...parameters];
  const begun = new Set(parameters);
  /** The variables that are written to. */
  const written = new Set<string | undefined>();
  /** The variables that `&` is applied to. */
  const addressed = new Set<string | undefined>();
  let mostArguments = 0;
  let mayReturnStruct = false;
  for (const node of nodesOf(body!))
    switch (node.kind) {
      case "declaration":
        variables.push(...node.variables);
        for (const variable of node.variables) if (!jumps && beginsAlone(variable)) begun.add(variable);
        break;
      case "switch":
        // The other clauses see a variable of this one, and may run without its beginning.
        for (const statement of node.clauses.flatMap(({ body }) => body))
          if (statement.kind === "declaration") statement.variables.forEach(({ local }) => written.add(local));
        break;
      case "assign":
      case "step":
        written.add(changedLocal(node));
        break;
      case "unary":
        addressed.add(changedLocal(node));
        break;
      case "call": {
        const callee = node.callee;
        if (callee.kind === "name" && !callee.local && callee.name.startsWith("__builtin_")) break;
        const type = callee.kind === "name" && !callee.local ? signature(callee.name) : undefined;
        // An indirect callee's exact type is only available during lowering.
        if (!type || type.returns.kind === "struct") mayReturnStruct = true;
        if (!type || type.variadic)
          mostArguments = Math.max(mostArguments, node.arguments.length - (type?.parameters.length ?? 0));
      }
    }
  let size = mostArguments * ARGUMENT_SIZE;
  const offsets = new Map<Variable, number>();
  const settled = new Set<Variable>();
  for (const variable of variables) {
    if (variable.storage !== "automatic") continue;
    if (isScalar(variable.type) && !addressed.has(variable.local)) {
      if (begun.has(variable) && !written.has(variable.local)) settled.add(variable);
      continue;
    }
    const type = completeType(variable);
    const offset = alignedTo(alignmentOf(type), size);
    offsets.set(variable, offset);
    size = offset + (sizeOf(type) ?? 0);
  }
  return {
    bytes: { kind: "i32", value: alignedTo(STACK_ALIGNMENT, size) },
    mayReturnStruct,
    hoisted: jumps ? variables.slice(parameters.length) : [],
    offsets,
    settled,
  };
}

/** Whether the variable has a value from its declaration on. `T *p = malloc(sizeof *p)` names it before that. */
const beginsAlone = ({ local, initializer }: Variable): boolean =>
  !!initializer && !nodesOf([initializer]).some((node) => node.kind === "name" && node.local === local);

/** The type with the length that the initializer gives an array. */
export const completeType = ({ type, initializer }: Variable): CType =>
  initializer ? initializerOf(type, initializer).type : type;
