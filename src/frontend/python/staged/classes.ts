// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The definition of a class at compile time. */
import { refuse } from "../diagnostics.js";
import type { ClassDefinition } from "../syntax.js";
import { type Evaluator, positional } from "./evaluator.js";
import { evaluate } from "./expressions.js";
import { Scope } from "./scope.js";
import { SPECIAL } from "./operators.js";
import { runStatements } from "./statements.js";
import { ClassObject } from "./values.js";

/** What the evaluation asks a class for. Any other name with a meaning in Python would be overlooked. */
const SPECIAL_NAMES: ReadonlySet<string> = new Set(
  [
    ..."init call len bool getitem setitem iter contains getattr str repr neg pos invert abs int float index round divmod eq ne lt le gt ge enter exit doc module post_init init_subclass".split(
      " ",
    ),
    // For copies in a file, which there are none of.
    ..."getstate setstate reduce".split(" "),
    ...Object.values(SPECIAL).flatMap((name) => [name, `r${name}`, `i${name}`]),
  ].map((name) => `__${name}__`),
);

export function classOf(run: Evaluator, scope: Scope, at: ClassDefinition): ClassObject {
  const bases = (at.bases ?? []).map((base) => {
    const found = evaluate(run, scope, base);
    return found.kind === "class" ? found : refuse("only a class of the program can be extended", base);
  });
  const type = new ClassObject(at.name, bases, at, scope.module.isLibrary, scope.qualified(at.name));
  const inside = new Scope(type.cells, scope, scope.module, "class", scope.qualified(at.name));
  const { body = [] } = at;
  runStatements(run, inside, body);
  for (const name of type.cells.keys())
    if (/^__\w+__$/.test(name) && !SPECIAL_NAMES.has(name)) refuse(`${name} in a class is not supported`, at);
  for (const statement of body)
    if (
      (statement.kind === "declaration" || (statement.kind === "assign" && statement.annotation)) &&
      statement.target.kind === "name"
    ) {
      if (/ClassVar|InitVar|KW_ONLY/.test(JSON.stringify(statement.annotation)))
        refuse("this annotation is not supported", statement);
      type.annotated.push(statement.target.name);
    }
  for (const value of type.cells.values()) {
    const method = value.kind === "descriptor" ? value.callee : value;
    if (method.kind === "function") method.owner ??= type;
  }
  const inherited = type.order.slice(1).find(({ cells }) => cells.has("__init_subclass__"));
  if (inherited) run.call(inherited.cells.get("__init_subclass__")!, positional(type), at);
  return type;
}
