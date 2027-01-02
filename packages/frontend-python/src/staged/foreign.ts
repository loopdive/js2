// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The modules of an evaluated program that are no Python: only the program that is left can call their functions. */
import { refuse } from "../diagnostics.js";
import type { Annotation, Definition, Expression, FunctionDefinition, Node } from "../syntax.js";
import { raise } from "./errors.js";
import type { Evaluator } from "./evaluator.js";
import { appendLater, listWith } from "./lists.js";
import { overValues } from "./loops.js";
import {
  type Arguments,
  Cells,
  isScalar,
  type LaterList,
  ListObject,
  ModuleObject,
  NONE,
  type ScalarType,
  typeName,
  type Value,
} from "./values.js";

/** Undefined where there is no module `module`. The answer describes what it exports as `name`, in Python's terms. */
export type FindForeign = (module: string) => ((name: string, at: Node) => Definition) | undefined;

export function foreignModule(
  module: string,
  definitionOf: (name: string, at: Node) => Definition,
  run: () => Evaluator,
): ModuleObject {
  const cells = new (class extends Cells {
    override get(name: string): Value {
      const definition = definitionOf(name, run().residual);
      if (definition.kind === "class") refuse(`'${name}' is a class, and only functions can be used here`, definition);
      return { kind: "builtin", name, call: (args, at) => called(run(), module, name, definition, args, at) };
    }
  })();
  return new ModuleObject(module, cells, "program");
}

function called(
  run: Evaluator,
  module: string,
  name: string,
  { parameters, returns }: FunctionDefinition,
  { values, keywords }: Arguments,
  at: Node,
): Value {
  const { residual } = run;
  const names = parameters.map((parameter) => parameter.name);
  const unknown = [...keywords.keys()].find((key) => names.indexOf(key) < values.length);
  if (values.length > names.length || unknown !== undefined)
    raise("TypeError", `${name}() takes the arguments (${names.join(", ")})`, at);
  const args: Expression[] = [];
  parameters.forEach((parameter, index) => {
    const value = values[index] ?? keywords.get(parameter.name);
    const what = `${name}(): '${parameter.name}'`;
    if (value && args.length < index) refuse(`${what} needs the arguments in front of it too`, at);
    if (value) args.push(argument(run, value, parameter.annotation!, what, at));
    else if (!parameter.standard) raise("TypeError", `${name}() missing the argument '${parameter.name}'`, at);
  });
  const call = residual.callIn(module, name, args, `${module.replaceAll(".", "_")}_${name}`);
  if (returns && returns.kind !== "none") {
    if (isScalarType(returns)) return residual.hold(returns.name, call);
    if (returns.kind === "list" && isScalarType(returns.element))
      return new ListObject(residual.holdList(returns.element.name, call));
    refuse(`${name}() returns ${typeText(returns)}`, at);
  }
  residual.emit({ kind: "expression", value: call });
  return NONE;
}

const SCALAR_TYPES: ReadonlySet<string> = new Set(["int", "float", "bool", "str"]);
type ScalarAnnotation = Annotation & { readonly kind: "name"; readonly name: ScalarType };
const isScalarType = (annotation: Annotation): annotation is ScalarAnnotation =>
  annotation.kind === "name" && SCALAR_TYPES.has(annotation.name);

function typeText(annotation: Annotation): string {
  if (annotation.kind === "name") return annotation.name;
  return annotation.kind === "list" ? `list[${typeText(annotation.element)}]` : "an object";
}

/** `value` as the program that is left hands it over: numbers, texts and lists of them. */
function argument(run: Evaluator, value: Value, wanted: Annotation, what: string, at: Node): Expression {
  const { residual } = run;
  const type = typeText(wanted);
  if (isScalar(value)) {
    const own = typeName(value);
    if (own === type) return residual.of(value);
    if (own === "int" && type === "float")
      return value.kind === "int"
        ? residual.of({ ...value, kind: "float" })
        : residual.call("float", [residual.of(value)]);
  }
  if (wanted.kind === "list" && value.kind === "list" && !value.known && isScalarType(wanted.element))
    return residual.of(laterList(run, value, wanted.element, what, at));
  if (wanted.kind === "list" && (value.kind === "list" || value.kind === "tuple" || value.kind === "range")) {
    const elements = run.iterate(value, at).map((item) => argument(run, item, wanted.element, what, at));
    return residual.holdAs(wanted, residual.make({ kind: "list", elements }));
  }
  const hint = value.kind === "instance" && value.type.find("tolist") ? ": tolist() makes one" : "";
  return refuse(`${what} has to be ${type}, not ${typeName(value)}${hint}`, at);
}

/** `list`, whose items only the run knows, with items of the type `wanted`. */
function laterList(run: Evaluator, list: ListObject, wanted: ScalarAnnotation, what: string, at: Node): LaterList {
  const content = list.content as LaterList;
  if (content.element === wanted.name) return content;
  const { residual } = run;
  const made = residual.holdList(wanted.name, listWith(residual, []));
  overValues(run, list, at, (item) => {
    appendLater(run, made, residual.hold(wanted.name, argument(run, item, wanted, what, at)), at);
    return undefined;
  });
  return made;
}
