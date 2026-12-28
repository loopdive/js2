// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The definition of a class at compile time. */
import { refuse } from "../diagnostics.js";
import type { ClassDefinition, Expression } from "../syntax.js";
import { type Evaluator, positional } from "./evaluator.js";
import { evaluate } from "./expressions.js";
import { Scope } from "./scope.js";
import { SPECIAL } from "./operators.js";
import { runStatements } from "./statements.js";
import { ClassObject } from "./values.js";

/** What the evaluation asks a class for. Any other name with a meaning in Python would be overlooked. */
const SPECIAL_NAMES: ReadonlySet<string> = new Set(
  [
    ..."copy new init call len bool getitem setitem delitem iter next contains getattr setattr delattr instancecheck format hash str repr neg pos invert abs int float index fspath round divmod eq ne lt le gt ge enter exit doc module qualname post_init init_subclass".split(
      " ",
    ),
    // For copies in a file, which there are none of.
    ..."getstate setstate reduce reduce_ex getnewargs".split(" "),
    ...Object.values(SPECIAL).flatMap((name) => [name, `r${name}`, `i${name}`]),
  ].map((name) => `__${name}__`),
);

export function classOf(run: Evaluator, scope: Scope, at: ClassDefinition): ClassObject {
  const bases = (at.bases ?? []).map((base) => {
    const found = evaluate(run, scope, base);
    if (found.kind === "builtin" && found.name === "type") return run.type;
    if (found === run.builtins.get("tuple")) return run.tupleBase;
    // `Generic[T]`
    return found.kind === "class" || found.kind === "annotation"
      ? found
      : refuse("only a class of the program can be extended", base);
  });
  const { isLibrary } = scope.module;
  const name = at.declaredName ?? at.name;
  const qualified = scope.qualified(name);
  const type = new ClassObject(
    name,
    bases.filter((base): base is ClassObject => base.kind === "class" && base !== run.object),
    at,
    isLibrary,
    qualified,
    at.metaclass && metaclassOf(run, scope, at.metaclass),
  );
  const inside = new Scope(type.cells, scope, scope.module, "class", qualified);
  const { body = [] } = at;
  runStatements(run, inside, body);
  for (const name of type.cells.keys())
    if (!isLibrary && /^__\w+__$/.test(name) && !SPECIAL_NAMES.has(name))
      refuse(`${name} in a class is not supported`, at);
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

function metaclassOf(run: Evaluator, scope: Scope, at: Expression): ClassObject {
  const found = evaluate(run, scope, at);
  if (found.kind !== "class" || !found.order.includes(run.type))
    return refuse("only a class that extends 'type' is supported as a metaclass", at);
  const other = ["__new__", "__init__", "__call__", "__setattr__", "__getattr__"].find((name) => found.find(name));
  return other ? refuse(`a metaclass with ${other} is not supported`, at) : found;
}
