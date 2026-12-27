// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What code does beside its result: what it changes, and what the prompt would show. */
import { returnsValue } from "../../annotating/flow.js";
import type { Expression, FunctionDefinition, Statement, StatementOf } from "../../syntax.js";
import type { Dependencies } from "./dependencies.js";
import { nodesOf } from "./names.js";
import { Unfit } from "./unfit.js";

/** What code can change besides variables. */
export interface Changes {
  /** The names of attributes that it assigns. */
  readonly fields: ReadonlySet<string>;
  /** Lists and dicts. */
  readonly contents: boolean;
}

/** The methods of lists and dicts that change them, by whether they always answer None. */
const CHANGING: ReadonlyMap<string, boolean> = new Map([
  ...["append", "extend", "insert", "remove", "clear", "sort", "reverse", "update"].map(
    (name) => [name, true] as const,
  ),
  ...["pop", "popitem", "setdefault"].map((name) => [name, false] as const),
]);

export function changesOf(code: readonly Statement[]): Changes {
  const targets = [
    ...nodesOf(code, "assign").flatMap(({ target, also = [] }) => [target, ...also]),
    ...nodesOf(code, "augmented", "for").map(({ target }) => target),
    ...nodesOf(code, "delete").flatMap((each) => each.targets),
  ];
  const calls = nodesOf(code, "call").some(({ callee }) => callee.kind === "attribute" && CHANGING.has(callee.name));
  return {
    fields: new Set(nodesOf(targets, "attribute").map(({ name }) => name)),
    contents: calls || nodesOf(targets, "index").length > 0 || nodesOf(code, "augmented").some(canExtend),
  };
}

/** `items += more` and `items *= 2` change the list itself. */
const canExtend = ({ operator, value }: StatementOf<"augmented">): boolean =>
  (operator === "+" && value.kind !== "int" && value.kind !== "float") || (operator === "*" && value.kind !== "float");

/** The prompt shows what `values` are, unless they are None. */
export function requireSilent(values: readonly Expression[], { functions, classes }: Dependencies): void {
  const methods = [...classes.values()].flatMap(({ definition }) => definition!.methods);
  const giveNone = (name: string, known: readonly FunctionDefinition[], isBuiltin: boolean): boolean => {
    const found = known.filter((each) => each.name === name);
    return found.length ? !found.some(returnsValue) : isBuiltin;
  };
  for (const value of values) {
    const callee = value.kind === "call" ? value.callee : undefined;
    const isSilent =
      callee?.kind === "attribute"
        ? giveNone(callee.name, methods, CHANGING.get(callee.name) === true)
        : callee?.kind === "name" && giveNone(callee.name, [...functions.values()], false);
    if (!isSilent) throw new Unfit("the prompt shows a value of an expression in it");
  }
}
