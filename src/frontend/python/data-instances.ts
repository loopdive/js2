// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What the program does with instances of a `@dataclass` that it cannot do with others. */
import { boundArguments } from "./arguments.js";
import type { PythonBody, PythonValue } from "./body.js";
import { refuse } from "./diagnostics.js";
import { checked, construct, isInstanceValue, readField } from "./instances.js";
import type { Expression, ExpressionOf, Parameter } from "./syntax.js";
import type { ValueType } from "./types.js";

/** `replace(instance, name=value)`; `lower` gives the value for a parameter of `__init__`. */
export function replaced(
  body: PythonBody,
  at: ExpressionOf<"call">,
  lower: (value: Expression, type: ValueType, parameter: Parameter) => PythonValue,
): PythonValue {
  const [of, more] = at.args;
  if (!of || more) refuse("replace() takes one instance and the new values by name", at);
  const value = body.value(of);
  if (!isInstanceValue(value) || !value.type.definition.data?.isInitialized)
    return refuse(`replace() of a value of type ${value.type} is not supported`, of);
  const { type } = value;
  const { definition, parameters } = type.method("__init__")!;
  const kept: Expression = { kind: "none", position: at.position };
  const wanted = definition.parameters.slice(1).map((each) => ({ ...each, standard: kept }));
  const given = boundArguments("replace", wanted, { ...at, args: [] }, (each, index) =>
    each === kept ? undefined : lower(each, parameters[index + 1]!, wanted[index]!),
  );
  const instance = checked(body, value, "_conversion_error", "replace() should be called on dataclass instances");
  const values = given.map((each, index) => each ?? readField(body, instance, wanted[index]!.name, at));
  return construct(body, type, values, at);
}
