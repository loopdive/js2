// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** PEP 585. Alias identity is distinct from the original class and from each new subscription. */
import { refuse } from "../diagnostics.js";
import type { Node } from "../syntax.js";
import { findAttribute } from "./attributes.js";
import { raise } from "./errors.js";
import type { Evaluator } from "./evaluator.js";
import { joined, reprOf } from "./text.js";
import {
  bool,
  type Builtin,
  type GenericAlias,
  isType,
  ListObject,
  NONE,
  type Scalar,
  str,
  tuple,
  type Value,
} from "./values.js";

const containers = new Set(
  "dict list tuple set frozenset type memoryview classmethod staticmethod defaultdict".split(" "),
);

const argsOf = (item: Value) => (item.kind === "tuple" ? item.items : [item]);

function alias(origin: Value, item: Value): GenericAlias {
  return { kind: "generic", origin, args: argsOf(item), unpacked: false };
}

export const aliasType: Builtin = {
  kind: "builtin",
  name: "GenericAlias",
  call({ values, keywords }, at) {
    if (keywords.size || values.length !== 2) return raise("TypeError", "GenericAlias() takes exactly 2 arguments", at);
    return alias(values[0]!, values[1]!);
  },
};

export function subscriptType(run: Evaluator, object: Value, item: Value, at: Node): Value {
  if (object.kind === "generic") return specialize(run, object, item, at);
  if (object.kind === "annotation") {
    if (object.alias) {
      if (!object.alias.params.items.length)
        return raise("TypeError", "Only generic type aliases are subscriptable", at);
      return alias(object, item);
    }
    if (object.name === "Union" && !object.variable) return { kind: "annotation", name: "Union", union: argsOf(item) };
    if (!object.variable) return alias(object, item);
  }
  if (object.kind === "class") {
    const meta = object.metaclass?.find("__getitem__");
    if (meta !== undefined) return run.call(meta, { values: [object, item], keywords: new Map() }, at);
    const hook = findAttribute(run, object, "__class_getitem__", at);
    if (hook && hook.kind !== "none") return run.call(hook, { values: [item], keywords: new Map() }, at);
    if (object.isFromLibrary && object.name === "Protocol") return object;
    if (!hook && object.find("__type_params__")) return alias(object, item);
    if (
      !hook &&
      object.order.some(
        (base) => base.builtin?.kind === "builtin" && base !== run.type && containers.has(base.builtin.name),
      )
    )
      return alias(object, item);
  }
  if (object.kind === "builtin" && containers.has(object.name)) return alias(object, item);
  if (object.kind === "class" || object.kind === "builtin" || object.kind === "annotation")
    return raise("TypeError", "type '" + object.name + "' is not subscriptable", at);
  return refuse("unsupported type subscription", at);
}

// Keep declaration order, even when a nested alias repeats a parameter.
export function parametersOf(args: readonly Value[]): Value[] {
  const params = new Set<Value>();
  const seen = new Set<Value>();
  function visit(arg: Value): void {
    if (seen.has(arg)) return;
    seen.add(arg);
    if (arg.kind === "annotation") {
      if (arg.variable) params.add(arg);
      arg.union?.forEach(visit);
    } else if (arg.kind === "generic") arg.args.forEach(visit);
    else if (arg.kind === "list") arg.known?.forEach(visit);
    else if (arg.kind === "tuple") arg.items.forEach(visit);
  }
  args.forEach(visit);
  return [...params];
}

function specialize(run: Evaluator, value: GenericAlias, item: Value, at: Node): GenericAlias {
  const params = parametersOf(value.args);
  const args = argsOf(item);
  for (const arg of args)
    if (arg.kind === "generic" && arg.unpacked && arg.origin.kind === "annotation" && arg.origin.name !== "Tuple")
      return raise("TypeError", "Unpack[...] must be used with a tuple type", at);
  if (!params.length || params.length !== args.length) {
    const repr = reprOf(run, value, at);
    const label = repr.kind === "str" ? repr.value : "GenericAlias";
    const tooMany = args.length > params.length;
    const count = tooMany ? "many" : "few";
    const expected = tooMany ? String(params.length) : "at least " + params.length;
    return raise(
      "TypeError",
      !params.length
        ? label + " is not a generic class"
        : `Too ${count} arguments for ${label}; actual ${args.length}, expected ${expected}`,
      at,
    );
  }
  const bindings = new Map(params.map((param, index) => [param, args[index]!]));
  const substitute = (arg: Value): Value => {
    if (arg.kind === "generic") return { ...arg, args: arg.args.map(substitute) };
    if (arg.kind === "annotation" && arg.union) return { ...arg, union: arg.union.map(substitute) };
    if (arg.kind === "tuple") return tuple(arg.items.map(substitute));
    if (arg.kind === "list" && arg.known) return new ListObject(arg.known.map(substitute));
    return bindings.get(arg) ?? arg;
  };
  return { ...value, args: value.args.map(substitute) };
}

export function aliasAttribute(run: Evaluator, value: GenericAlias, name: string, at: Node): Value | undefined {
  switch (name) {
    case "__origin__":
      return value.origin;
    case "__args__":
      return tuple(value.args);
    case "__parameters__":
      return tuple(parametersOf(value.args));
    case "__unpacked__":
      return bool(value.unpacked);
    case "__typing_unpacked_tuple_args__":
      return value.unpacked && value.origin === run.builtins.get("tuple") ? tuple(value.args) : NONE;
    case "__mro_entries__":
      return { kind: "builtin", name, call: () => tuple([value.origin]) };
    default:
      return findAttribute(run, value.origin, name, at);
  }
}

export function typeText(run: Evaluator, value: Value, at: Node): Scalar {
  const render = (arg: Value) => typeText(run, arg, at);
  if (value.kind === "generic") {
    const args = value.args.length ? value.args : [tuple([])];
    return joined(run, [
      str(value.unpacked ? "*" : ""),
      render(value.origin),
      str("["),
      ...args.flatMap((arg, i) => (i ? [str(", "), render(arg)] : [render(arg)])),
      str("]"),
    ]);
  }
  if (value.kind === "annotation") {
    if (value.union)
      return joined(
        run,
        value.union.flatMap((v, i) => (i ? [str(" | "), render(v)] : [render(v)])),
      );
    if (value.alias || value.declared || value.variable === "TypeVarTuple") return str(value.name);
    return str((value.variable ? "~" : "typing.") + value.name);
  }
  if (value.kind === "builtin" && isType(value)) return str(value.name);
  if (value.kind === "class") {
    const module = value.find("__module__");
    const prefix = module?.kind === "str" && module.value !== "builtins" ? module.value + "." : "";
    return str(prefix + value.qualifiedName);
  }
  if (value.kind === "ellipsis") return str("...");
  if (value.kind === "list" && value.known) {
    const parts: Scalar[] = [str("[")];
    const n = value.known.length;
    for (let i = 0; i < n; i++) {
      if (i) parts.push(str(", "));
      const arg = value.known?.[i] ?? raise("IndexError", "list index out of range", at);
      parts.push(render(arg));
    }
    return joined(run, [...parts, str("]")]);
  }
  return reprOf(run, value, at);
}
