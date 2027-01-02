// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** PEP 695 names have their own scope. Only a successful evaluation populates the cache. */
import type { Expression, Node, TypeParameter } from "../syntax.js";
import { parametersOf } from "./generics.js";
import { raise } from "./errors.js";
import type { Evaluator } from "./evaluator.js";
import { evaluate } from "./expressions.js";
import { nextItem, iteratorOf } from "./iteration.js";
import { Scope } from "./scope.js";
import { type AnnotationValue, type Arguments, bool, str, Cells, NONE, tuple, type Value } from "./values.js";

export function unpackedParameter(run: Evaluator, param: Value, at: Node): Value {
  if (param.kind !== "annotation" || !(param.alias || param.variable === "TypeVarTuple")) return param;
  return {
    kind: "generic",
    origin: run.importModule("typing", at).cells.get("Unpack")!,
    args: [param],
    unpacked: false,
  };
}

function deferred(run: Evaluator, scope: Scope, expr: Expression): () => Value {
  const cache = new Cells();
  return () => {
    const cached = cache.get("value");
    if (cached) return cached;
    const value =
      expr.kind === "starred"
        ? nextItem(run, iteratorOf(run, evaluate(run, scope, expr.value), expr), expr)
        : evaluate(run, scope, expr);
    run.heap.set(cache, "value", value);
    return value;
  };
}

/** Expressions in the annotation itself can see a class namespace. Nested code skips it. */
class AnnotationScope extends Scope {
  override get inside(): Scope {
    const lexical = this.outer!.inside;
    return lexical === this.outer ? this : new Scope(this.cells, lexical, this.module);
  }
}

export function annotationAttribute(
  run: Evaluator,
  object: AnnotationValue,
  name: string,
  at: Node,
): Value | undefined {
  if (name === "__name__") return str(object.name);
  if (name === "__module__" && !object.variable && !object.alias && !object.union) return str("typing");
  if (object.alias) {
    if (name === "__module__") return object.alias.module;
    if (name === "__value__") return object.alias.value();
    if (name === "__type_params__") return object.alias.params;
    if (name === "__parameters__") return tuple(object.alias.params.items.map((p) => unpackedParameter(run, p, at)));
  }
  if (object.variable) {
    if (name === "__bound__" || name === "__constraints__") {
      if (name === "__bound__") return object.constraints ? NONE : (object.bound?.() ?? NONE);
      return object.constraints ? object.bound!() : tuple([]);
    }
    if (name === "__typing_prepare_subst__" && object.variable === "TypeVar")
      return {
        kind: "builtin",
        name,
        call: ({ values: [alias, args, ...extra], keywords }, site) => {
          if (!alias || args?.kind !== "tuple" || extra.length || keywords.size)
            return raise("TypeError", "__typing_prepare_subst__ requires an alias and a tuple", site);
          return run.callMethod(
            run.importModule("typing", site),
            "_typevar_prepare_subst",
            [object, alias, args],
            site,
          );
        },
      };
    if (name === "__default__") return object.defaultType?.() ?? run.importModule("typing", at).cells.get("NoDefault")!;
    if (name === "has_default") return { kind: "builtin", name, call: () => bool(!!object.defaultType) };
    if (name === "__covariant__") return object.covariant ?? bool(false);
    if (name === "__contravariant__") return object.contravariant ?? bool(false);
    if (name === "__infer_variance__") return bool(!!object.declared);
  }
  if (object.union && name === "__module__") return str("typing");
  if (object.union && name === "__args__") return tuple(object.union);
  if (object.union && name === "__parameters__") return tuple(parametersOf(object.union));
  return undefined;
}

export function parameterScope(run: Evaluator, outer: Scope, params: readonly TypeParameter[]): Scope {
  const scope = new AnnotationScope(new Cells(), outer, outer.module);
  for (const { name, declaredName, flavor, bound, defaultType } of params) {
    scope.cells.set(name, {
      kind: "annotation",
      name: declaredName ?? name,
      variable: flavor,
      declared: true,
      constraints: bound?.kind === "tuple",
      bound: bound ? deferred(run, scope, bound) : undefined,
      defaultType: defaultType ? deferred(run, scope, defaultType) : undefined,
    });
  }
  return scope;
}

export function declareAlias(
  run: Evaluator,
  outer: Scope,
  name: string,
  params: readonly TypeParameter[],
  expr: Expression,
): AnnotationValue {
  const scope = parameterScope(run, outer, params);
  const module = outer.module.cells.get("__name__") ?? NONE;
  return {
    kind: "annotation",
    name,
    alias: { module, params: tuple([...scope.cells.values()]), value: deferred(run, scope, expr) },
  };
}

export function typingConstructor(
  run: Evaluator,
  flavor: string,
  { values, keywords }: Arguments,
  at: Node,
): AnnotationValue {
  const name = values[0] ?? keywords.get("name");
  if (name?.kind !== "str" || (values.length && keywords.has("name")))
    return raise("TypeError", flavor + " requires a name", at);
  if (flavor === "TypeAliasType") {
    const value = values[1] ?? keywords.get("value");
    const params = keywords.get("type_params") ?? tuple([]);
    if (
      !value ||
      values.length > 2 ||
      (values[1] && keywords.has("value")) ||
      params.kind !== "tuple" ||
      [...keywords.keys()].some((k) => !["name", "value", "type_params"].includes(k))
    )
      return raise("TypeError", "invalid arguments to TypeAliasType", at);
    let hasDefault = false;
    for (const p of params.items) {
      if (p.kind !== "annotation" || !p.variable) return raise("TypeError", "Expected a type param", at);
      if (hasDefault && !p.defaultType)
        return raise("TypeError", "non-default type parameter '" + p.name + "' follows default type parameter", at);
      hasDefault ||= !!p.defaultType;
    }
    const module =
      [...run.frames]
        .reverse()
        .find((frame) => frame.cells.has("__name__"))
        ?.cells.get("__name__") ?? NONE;
    return { kind: "annotation", name: name.value, alias: { module, params, value: () => value } };
  }
  if (flavor !== "TypeVar" && flavor !== "TypeVarTuple" && flavor !== "ParamSpec")
    return raise("TypeError", "unknown type parameter", at);
  const bound = values.length > 1 ? tuple(values.slice(1)) : keywords.get("bound");
  const standard = keywords.get("default");
  return {
    kind: "annotation",
    name: name.value,
    variable: flavor,
    constraints: values.length > 1,
    covariant: keywords.get("covariant"),
    contravariant: keywords.get("contravariant"),
    bound: bound ? () => bound : undefined,
    defaultType: standard ? () => standard : undefined,
  };
}
