// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What a program does with instances and None: make them, read and write their fields, call their methods. */
import type { IrValueId } from "../../ir/core/nodes.js";
import { irBool } from "../../ir/numeric/boolean-brand.js";
import type { PythonBody, PythonValue } from "./body.js";
import { type InstanceType, isInstance, methodName } from "./classes.js";
import { textConstant, truthConstant } from "./constants.js";
import { refuse } from "./diagnostics.js";
import { DATACLASSES_MODULE } from "./library.js";
import { argumentIndex } from "./matches.js";
import type { PythonModule } from "./module.js";
import type { ExpressionOf, Node } from "./syntax.js";
import { isStruct, structOf } from "./structs.js";
import { isCounted, isList, ownStorage, type ValueType } from "./types.js";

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

/** `value` after a check; for None, `failure` raises what Python says `about` it, such as the name of an attribute. */
export function checked(body: PythonBody, value: InstanceValue, failure: string, about: string): InstanceValue {
  if (!isPresent(body, value)) body.failIf(body.builder.emitRefIsNull(value.id), failure, about);
  return present(body, value);
}

/** Whether `type` is a class of the prelude, whose members the program does not have. */
const isHidden = (body: PythonBody, { module }: InstanceType): boolean => module.isPrelude && body.module !== module;

/** The field that the argument `index` of a pattern for the class of `object` stands for. */
function argumentOf({ type }: PythonValue, index: number, at: Node): string {
  const names = isInstance(type) ? type.matched : [];
  return names[index] ?? refuse(`${type}() accepts ${names.length} positional sub-patterns`, at);
}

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

export function readField(body: PythonBody, object: PythonValue, attribute: string, at: Node): PythonValue {
  const name = argumentIndex(attribute) === undefined ? attribute : argumentOf(object, argumentIndex(attribute)!, at);
  const { instance, type } = fieldOf(body, object, name, at);
  const owner = checked(body, instance, "_no_attribute", name);
  const getter = instance.type.accessor("get", name);
  if (getter) return body.call(getter, [owner], at)!;
  const id = body.builder.emitClassGet(owner.id, name, ownStorage(type));
  return { ...body.shared(type, id), place: instance.type.placeOf(name) };
}

export function writeField(body: PythonBody, object: PythonValue, name: string, value: PythonValue, at: Node): void {
  const { instance, type } = fieldOf(body, object, name, at);
  const { isForeign } = instance.type;
  const held = isForeign ? forTypeScript(value, type) : value;
  if (type !== held.type) refuse(`'${name}' is of type ${type} and cannot hold a value of type ${value.type}`, at);
  const owner = checked(body, instance, "_no_attribute_to_set", name);
  if (isForeign || instance.type.isProperty(name)) {
    const setter = instance.type.accessor("set", name) ?? refuse(`'${name}' cannot be changed`, at);
    body.call(setter, [owner, held], at);
    return;
  }
  const { builder } = body;
  const storage = ownStorage(type);
  const id = body.intoStorage(held, storage);
  const before = isCounted(type) && builder.emitClassGet(owner.id, name, storage);
  builder.emitClassSet(owner.id, name, id);
  if (before) body.ownership.release(before);
}

/** The same for code of the program outside of `__init__`: the instances of a frozen class do not change. */
export function changeField(body: PythonBody, object: PythonValue, name: string, value: PythonValue, at: Node): void {
  if (!isInstanceValue(object) || !object.type.definition.data?.isFrozen) {
    writeField(body, object, name, value, at);
    return;
  }
  if (object.type.definition.enumeration) refuse("a member of an enum cannot be changed", at);
  const { instance } = fieldOf(body, object, name, at);
  checked(body, instance, "_no_attribute_to_set", name);
  body.callLibrary(DATACLASSES_MODULE, "_refuse_change", [textConstant(body, name)], at);
}

/** The instance whose method `name` is called: Python looks it up before it evaluates the arguments. */
export function receiverOf(body: PythonBody, object: InstanceValue, name: string, at: Node): InstanceValue {
  // None has these too.
  if (name.startsWith("__") || isHidden(body, object.type)) refuse(`a direct call of ${name} is not supported`, at);
  if (!object.type.hasMethod(name))
    refuse(`${object.type} has no method '${name}'${object.type.isForeign ? " with types that Python knows" : ""}`, at);
  return checked(body, object, "_no_attribute", name);
}

/** The static method that `at` names, as in `Point.parse`, or `self.parse` in `__init__`, which needs no instance there. */
export function staticMethod(
  body: PythonBody,
  { object, name }: ExpressionOf<"attribute">,
): { readonly module: PythonModule; readonly name: string } | undefined {
  if (object.kind !== "name") return undefined;
  const { initialization, module } = body;
  const isOwn = object.name === initialization?.self;
  if (!isOwn && body.isVariable(object.name)) return undefined;
  const type = isOwn ? initialization.type : module.class(object.name);
  if (!type?.isStatic(name)) return undefined;
  body.useOfModule(`${type}`, object);
  return { module: type.module, name: methodName(`${type}`, name) };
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

/** `lower` of the instance `value`, or `missing` for None; what `mapped` is for an optional value. */
export const mappedInstance = (
  body: PythonBody,
  value: InstanceValue,
  type: ValueType,
  lower: (inside: InstanceValue) => IrValueId,
  missing: () => IrValueId,
): PythonValue => body.choose(type, isNotNone(body, value), () => lower(present(body, value)), missing);
