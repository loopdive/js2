// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What the program does with instances of a `@dataclass` that it cannot do with others. */
import { boundArguments } from "./arguments.js";
import type { PythonBody, PythonValue } from "./body.js";
import { refuse } from "./diagnostics.js";
import type { IrValueId } from "../../ir/core/nodes.js";
import { textConstant } from "./constants.js";
import { isDictValue, newDict, setItem } from "./dictionaries.js";
import {
  checked,
  construct,
  type InstanceValue,
  isInstanceValue,
  isNotNone,
  isPresent,
  present,
  readField,
} from "./instances.js";
import { DATACLASSES_MODULE, internalCalls } from "./library.js";
import { isListValue } from "./lists.js";
import { isOptionalValue, mapped, nothing, type OptionalType } from "./optionals.js";
import { adapted, eachArm, isUnionValue } from "./unions.js";
import type { Expression, ExpressionOf, Node, Parameter } from "./syntax.js";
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

/** The fields of `value` in a new dictionary, as `asdict` gives them. */
function fieldsOf(body: PythonBody, value: PythonValue, at: Node): PythonValue {
  if (!isInstanceValue(value) || !isDataInstance(value))
    return refuse(`asdict() of a value of type ${value.type} is not supported`, at);
  const instance = checked(body, value, "_conversion_error", "asdict() should be called on dataclass instances");
  const fields = newDict(body, body.module.dictOf("str", body.module.any, at));
  for (const { name } of value.type.definition.fields ?? []) {
    const key: PythonValue = { type: "str", id: textConstant(body, name).id };
    setItem(body, fields, key, copied(body, readField(body, instance, name, at), at), at);
  }
  return fields;
}

const isDataInstance = ({ type: { definition } }: InstanceValue): boolean =>
  definition.data !== undefined && !definition.enumeration;

/** What `asdict` puts in the place of `value`: an `Any` that shares nothing with it. */
function copied(body: PythonBody, value: PythonValue, at: Node): PythonValue {
  const { any } = body.module;
  const copy = (inside: PythonValue): IrValueId => copied(body, inside, at).id;
  const none = (): IrValueId => nothing(body, any as OptionalType).id;
  if (isOptionalValue(value)) return mapped(body, value, any, copy, none);
  if (isUnionValue(value)) return eachArm(body, value, any, copy);
  if (isInstanceValue(value) && !isPresent(body, value))
    return body.choose(any, isNotNone(body, value), () => copy(present(body, value)), none);
  const call = (name: string): PythonValue =>
    adapted(body, body.callLibrary(DATACLASSES_MODULE, name, [value], at)!, any);
  if (isInstanceValue(value) && isDataInstance(value)) return call("asdict");
  if (isListValue(value)) return call("_copy_list");
  if (isDictValue(value) && value.type.name === "dict" && value.type.keyType === "str") return call("_copy_dict");
  const held = adapted(body, value, any);
  return held.type === any ? held : refuse(`asdict() with a value of type ${value.type} inside is not supported`, at);
}

/** What only the code of `dataclass-code.ts` can call. */
export const internalDataCall = internalCalls(DATACLASSES_MODULE, {
  _fields: (body, [of], at) => fieldsOf(body, of!, at),
  _copy: (body, [value], at) => copied(body, value!, at),
});
