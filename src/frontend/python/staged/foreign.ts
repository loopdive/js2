// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The modules of an evaluated program that are no Python: only the program that is left can call their functions. */
import { refuse } from "../diagnostics.js";
import type { Annotation, Definition, Expression, FunctionDefinition, Node } from "../syntax.js";
import { raise } from "./errors.js";
import type { Evaluator } from "./evaluator.js";
import {
  type Arguments,
  Cells,
  type Dynamic,
  isScalar,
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
  const call = residual.call(residual.foreignName(module, name), args);
  const type = returns && returns.kind !== "none" ? typeText(returns) : undefined;
  if (type) return residual.hold(isKnownType(type) ? type : refuse(`${name}() returns ${type}`, at), call);
  residual.emit({ kind: "expression", value: call });
  return NONE;
}

const KNOWN_TYPES: ReadonlySet<string> = new Set("int float bool str list[int] list[float] list[str]".split(" "));
const isKnownType = (type: string): type is Dynamic["type"] => KNOWN_TYPES.has(type);

function typeText(annotation: Annotation): string {
  if (annotation.kind === "name") return annotation.name;
  return annotation.kind === "list" ? `list[${typeText(annotation.element)}]` : "an object";
}

/** `value` as the program that is left hands it over: numbers, texts and lists of them. */
function argument(run: Evaluator, value: Value, wanted: Annotation, what: string, at: Node): Expression {
  const { residual } = run;
  const type = typeText(wanted);
  if (value.kind === "dynamic" && value.type === type) return residual.of(value);
  if (isScalar(value) && isKnownType(type)) {
    const own = typeName(value) as ScalarType;
    if (own === type) return residual.of(value);
    if (own === "int" && type === "float")
      return value.kind === "int"
        ? residual.of({ ...value, kind: "float" })
        : residual.call("float", [residual.of(value)]);
  }
  if (wanted.kind === "list" && (value.kind === "list" || value.kind === "tuple" || value.kind === "range")) {
    const elements = run.iterate(value, at).map((item) => argument(run, item, wanted.element, what, at));
    // The variable says what an empty list is a list of.
    const { name } = residual.fresh("int");
    residual.emit({
      kind: "assign",
      target: residual.name(name),
      annotation: wanted,
      value: residual.make({ kind: "list", elements }),
    });
    return residual.name(name);
  }
  const hint = value.kind === "instance" && value.type.find("tolist") ? ": tolist() makes one" : "";
  return refuse(`${what} has to be ${type}, not ${value.kind === "dynamic" ? value.type : typeName(value)}${hint}`, at);
}
