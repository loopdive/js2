// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** How the translation and the program call functions of a module of the library. */
import type { PythonBody, PythonValue } from "./body.js";
import { refuse } from "./diagnostics.js";
import type { GenericFunction } from "./generic.js";
import type { Expression, ExpressionOf, Node } from "./syntax.js";

type LibraryCall<Result> = (body: PythonBody, name: string, args: readonly PythonValue[], at: Node) => Result;

/** `run` calls a function of `module` and answers undefined if it returns nothing; `ask` is for one that returns a value. */
export function callsTo(module: string): {
  readonly run: LibraryCall<PythonValue | undefined>;
  readonly ask: LibraryCall<PythonValue>;
} {
  const run: LibraryCall<PythonValue | undefined> = (body, name, args, at) => body.callLibrary(module, name, args, at);
  return { run, ask: (...call) => run(...call)! };
}

/** What `math.sin` or `chain.from_iterable` is; undefined for an attribute of a value. */
export function functionOfLibrary(body: PythonBody, at: ExpressionOf<"attribute">): GenericFunction | undefined {
  const { object, name } = at;
  const module = body.libraryNamed(object);
  if (module) return module.offered(name) ?? refuse(`${module.name}.${name} is not supported`, at);
  const isFunction = object.kind === "name" && !body.isVariable(object.name);
  const outer =
    object.kind === "attribute" ? functionOfLibrary(body, object) : isFunction && body.module.generic(object.name);
  return outer ? outer.module.generic(`_${outer.definition.name}_${name}`) : undefined;
}

/** The function of the library that the callee of a call names. */
export function calleeInLibrary(body: PythonBody, callee: Expression): GenericFunction | undefined {
  if (callee.kind === "attribute") return functionOfLibrary(body, callee);
  return callee.kind === "name" && !body.isVariable(callee.name) ? body.module.generic(callee.name) : undefined;
}
