// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What a program does with instances and None: make them, read and write their fields, call their methods. */
import type { IrValueId } from "../../ir/core/nodes.js";
import { irBool } from "../../ir/numeric/boolean-brand.js";
import type { PythonBody, PythonValue } from "./body.js";
import { type InstanceType, isInstance } from "./classes.js";
import { textConstant, truthConstant } from "./constants.js";
import { refuse } from "./diagnostics.js";
import type { PythonFunction } from "./module.js";
import type { Node, OrderComparison } from "./syntax.js";
import { isStruct, structOf } from "./structs.js";
import { isTuple } from "./tuples.js";
import { isList, ownStorage, type ValueType } from "./types.js";

export type InstanceValue = PythonValue & { readonly type: InstanceType };
export const isInstanceValue = (value: PythonValue): value is InstanceValue => isInstance(value.type);

export const none = ({ builder }: PythonBody, type: InstanceType): InstanceValue => ({
  type,
  id: builder.emitConst({ kind: "null", ty: type.irType }, type.irType),
});

/** Whether `value` is surely no None, by the type of what carries it. */
export const isPresent = ({ builder }: PythonBody, { id }: InstanceValue): boolean => isStruct(builder, id);

/** `value`, which is no None. */
export const present = (body: PythonBody, value: InstanceValue): InstanceValue => ({
  ...value,
  id: structOf(body.builder, value.id, value.type),
});

/** `value` after a check; `failure` raises what Python says about the attribute `name` of None. */
function checked(body: PythonBody, value: InstanceValue, failure: string, name: string): InstanceValue {
  if (!isPresent(body, value)) body.failIf(body.builder.emitRefIsNull(value.id), failure, name);
  return present(body, value);
}

/** Whether `type` is a class of the prelude, whose members the program does not have. */
const isHidden = (body: PythonBody, { module }: InstanceType): boolean => module.isPrelude && body.module !== module;

/** The type of the field, or a refusal: for a value of another type, or for a field that `__init__` does not assign. */
function fieldOf(
  body: PythonBody,
  object: PythonValue,
  name: string,
  at: Node,
): { readonly instance: InstanceValue; readonly type: ValueType } {
  if (!isInstanceValue(object) || isHidden(body, object.type))
    return refuse(`the attribute '${name}' of ${object.type} is not supported`, at);
  const type =
    object.type.field(name) ??
    refuse(
      object.type.isForeign
        ? `${object.type} has no field '${name}' of a type that Python knows`
        : `${object.type} has no field '${name}', or its type is not known yet: declare '${name}: type' in the class`,
      at,
    );
  return { instance: object, type };
}

export function readField(body: PythonBody, object: PythonValue, name: string, at: Node): PythonValue {
  const { instance, type } = fieldOf(body, object, name, at);
  const owner = checked(body, instance, "_no_attribute", name);
  if (instance.type.isForeign) return body.call(instance.type.accessor("get", name)!, [owner], at)!;
  return body.fromStorage(type, body.builder.emitClassGet(owner.id, name, ownStorage(type)));
}

export function writeField(body: PythonBody, object: PythonValue, name: string, value: PythonValue, at: Node): void {
  const { instance, type } = fieldOf(body, object, name, at);
  const { isForeign } = instance.type;
  const held = isForeign ? forTypeScript(value, type) : value;
  if (type !== held.type) refuse(`'${name}' is of type ${type} and cannot hold a value of type ${value.type}`, at);
  const owner = checked(body, instance, "_no_attribute_to_set", name);
  if (isForeign) {
    const setter = instance.type.accessor("set", name) ?? refuse(`'${name}' cannot be changed`, at);
    body.call(setter, [owner, held], at);
  } else body.builder.emitClassSet(owner.id, name, body.intoStorage(held, ownStorage(type)));
}

/** The method `name` of an instance, bound to it: Python looks it up before it evaluates the arguments. */
export function methodOf(
  body: PythonBody,
  object: InstanceValue,
  name: string,
  at: Node,
): { readonly instance: InstanceValue; readonly method: PythonFunction } {
  // None has these too.
  if (name.startsWith("__") || isHidden(body, object.type)) refuse(`a direct call of ${name} is not supported`, at);
  const method =
    object.type.method(name) ??
    refuse(`${object.type} has no method '${name}'${object.type.isForeign ? " with types that Python knows" : ""}`, at);
  return { instance: checked(body, object, "_no_attribute", name), method };
}

/** `type(…)`; `args` are those of `__init__` without the instance. */
export function construct(body: PythonBody, type: InstanceType, args: readonly PythonValue[], at: Node): InstanceValue {
  body.useOfCallee({ module: type.module, name: type.definition.name }, at);
  const initializer = type.method("__init__");
  if (initializer) body.useOfCallee(initializer, at);
  else if (type.isForeign) refuse(`Python cannot make a ${type}: its constructor is not public or not known`, at);
  const ids = args.map(({ id }) => id);
  const made = body.builder.emitCall(type.module.constructorRef(type), ids, type.irType);
  return present(body, { type, id: made });
}

/** The method that can answer `operator` for two instances of `type`. */
export const orderOf = (type: InstanceType, operator: OrderComparison): PythonFunction | undefined =>
  operator === "<" || operator === ">" ? type.method("__lt__") : undefined;

/** The order of two instances; undefined if their class has none. */
export function ordered(
  body: PythonBody,
  operator: OrderComparison,
  left: InstanceValue,
  right: InstanceValue,
  at: Node,
): IrValueId | undefined {
  const method = orderOf(left.type, operator);
  if (!method) return undefined;
  // Without `__gt__`, Python asks the right one whether it is less.
  const [asked, other] = operator === "<" ? [left, right] : [right, left];
  if (!isPresent(body, asked))
    body.rarely(body.builder.emitRefIsNull(asked.id), () => raiseNoOrder(body, operator, left, right));
  return body.call(method, [present(body, asked), other], at)!.id;
}

/** Raise what Python raises for `left operator right` between values without an order. */
export function raiseNoOrder(body: PythonBody, operator: string, left: PythonValue, right: PythonValue): void {
  const typeOf = (value: PythonValue): PythonValue => {
    if (!isInstanceValue(value) || isPresent(body, value)) return nameOfType(body, value);
    const name = (): IrValueId => nameOfType(body, { ...value, ...present(body, value) }).id;
    return body.choose("str", isNotNone(body, value), name, () => textConstant(body, "NoneType").id);
  };
  body.runPrelude("_no_order", textConstant(body, operator), typeOf(left), typeOf(right));
}

/** `type(value).__name__` for a value that is not None. */
function nameOfType(body: PythonBody, value: PythonValue): PythonValue {
  const { type } = value;
  // All exceptions are of one class here.
  if (isInstance(type) && type.module.isPrelude) return body.call(type.method("_get_name")!, [value], type.definition)!;
  return textConstant(body, nameOf(type));
}

/** The name of `type` without those of its elements. */
export const nameOf = (type: ValueType): string => (isTuple(type) ? "tuple" : isList(type) ? "list" : `${type}`);

/** Whether two values of one class are the same instance, or both None. */
export function isSame(body: PythonBody, left: InstanceValue, right: InstanceValue): IrValueId {
  const { type } = left;
  // Python gets a new struct for a foreign object each time it sees it.
  if (type.isForeign) return body.call(type.method("is")!, [left, right], type.definition)!.id;
  return body.builder.emitBinary("ref.eq", left.id, right.id, irBool());
}

/** `value` for a place of the type `type` in TypeScript, where an `int` is a number like any other. */
export const forTypeScript = (value: PythonValue, type: ValueType): PythonValue =>
  takesNumbers(value.type, type) ? { type, id: value.id } : value;
const takesNumbers = (given: ValueType, wanted: ValueType): boolean =>
  isList(given) && isList(wanted) ? takesNumbers(given.element, wanted.element) : given === "int" && wanted === "float";

export const isNotNone = (body: PythonBody, value: InstanceValue): IrValueId =>
  isPresent(body, value)
    ? truthConstant(body, true).id
    : body.builder.emitUnary("i32.eqz", body.builder.emitRefIsNull(value.id), irBool());
