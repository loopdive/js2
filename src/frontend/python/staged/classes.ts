// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The definition of a class at compile time. */
import { refuse } from "../diagnostics.js";
import type { ClassDefinition, Node } from "../syntax.js";
import type { Evaluator } from "./evaluator.js";
import { raise, Raised } from "./errors.js";
import { exceptionOf } from "./exceptions.js";
import { quoted } from "./text.js";
import { argumentsOf } from "./expressions.js";
import { parameterScope, unpackedParameter } from "./type-parameters.js";
import { Scope } from "./scope.js";
import { installSlots } from "./slots.js";
import { SPECIAL_NAMES } from "./special-names.js";
import { runStatements } from "./statements.js";
import { descriptorOf } from "./descriptors.js";
import { type Arguments, ClassObject, DictObject, NONE, str, tuple, typeName, type Value } from "./values.js";

function baseClasses(run: Evaluator, bases: readonly Value[], at: Node): ClassObject[] {
  const classes: ClassObject[] = [];
  for (const value of bases) {
    if (value.kind === "builtin" && value.name === "TypeAliasType")
      return raise("TypeError", "type 'typing.TypeAliasType' is not an acceptable base type", at);
    if (value === run.builtins.get("bool")) return raise("TypeError", "type 'bool' is not an acceptable base type", at);
    if (value === run.object || value.kind === "annotation") continue;
    const base = value.kind === "class" ? value : run.builtinBases.get(value);
    if (!base) return refuse("only a class of the program can be extended", at);
    if (classes.includes(base)) return raise("TypeError", `duplicate base class ${base.name}`, at);
    classes.push(base);
  }
  const layouts = new Set(classes.flatMap((base) => base.order.filter((part) => part.builtin && part !== run.type)));
  if (layouts.size > 1) return raise("TypeError", "multiple bases have instance lay-out conflict", at);
  return classes;
}

class ClassNamespace extends DictObject {
  constructor(
    readonly statement: ClassDefinition,
    readonly isLibrary: boolean,
  ) {
    super();
  }
}

export function classOf(run: Evaluator, scope: Scope, at: ClassDefinition): Value {
  const outer = at.typeParameters ? parameterScope(run, scope, at.typeParameters) : scope.inside;
  const { values: bases, keywords } = argumentsOf(
    run,
    at.typeParameters ? outer : scope,
    at.bases ?? [],
    at.classKeywords ?? [],
  );
  if (at.typeParameters && bases.includes(run.object))
    return raise("TypeError", "Cannot create a consistent method resolution order (MRO) for bases object, Generic", at);
  const { isLibrary } = scope.module;
  const resolved = bases.map((base) => (base.kind === "generic" ? base.origin : base));
  const classes = baseClasses(run, resolved, at);
  const meta = metaclassOf(run, classes, keywords.get("metaclass"), at);
  keywords.delete("metaclass");
  const name = at.declaredName ?? at.name;
  const qualified = scope.qualified(name);
  // exec(code, {}) resolves __name__ in builtins when defining a class.
  const moduleName = scope.module.cells.get("__name__") ?? run.builtins.get("__name__") ?? str("builtins");
  const maker = meta?.find("__new__");
  const body = (cells: Scope["cells"]) => {
    const frame = new Scope(cells, outer.inside, scope.module, "class", qualified);
    if (at.body) frame.declare(at.body);
    if (at.typeParameters) {
      const params = tuple([...outer.cells.values()]);
      cells.set("__type_params__", params);
      cells.set("__parameters__", tuple(params.items.map((param) => unpackedParameter(run, param, at))));
    }
    const first = at.body?.[0];
    if (first?.kind === "expression" && first.value.kind === "str") cells.set("__doc__", str(first.value.value));
    runStatements(run, frame, at.body ?? []);
    if (bases.some((base, i) => base !== resolved[i])) cells.set("__orig_bases__", tuple(bases));
    return frame;
  };
  if (meta && maker && (maker !== run.type.find("__new__") || meta.find("__init__"))) {
    const namespace = new ClassNamespace(at, isLibrary);
    namespace.cells.set("__module__", moduleName);
    namespace.cells.set("__qualname__", str(qualified));
    const frame = body(namespace.cells);
    const made = run.construct(meta, { values: [str(name), tuple(resolved), namespace], keywords }, at);
    frame.bindClass(made);
    if (made.kind === "class") made.annotationScope = frame;
    return made;
  }
  const type = new ClassObject(name, classes, at, isLibrary, qualified, meta);
  if (!isLibrary) type.cells.set("__module__", moduleName);
  type.annotationScope = body(type.cells);
  type.annotationScope.bindClass(type);
  return finishClass(run, type, at, isLibrary, keywords);
}

/** A metaclass can change the namespace or delegate construction to a different metaclass. */
export function classFromNamespace(
  run: Evaluator,
  [cls, name, bases, namespace]: readonly Value[],
  at: Node,
  keywords: Arguments["keywords"],
): ClassObject {
  if (!cls || name?.kind !== "str" || bases?.kind !== "tuple" || namespace?.kind !== "dict")
    return refuse("type.__new__() needs a metaclass, name, bases and namespace", at);
  const statement: ClassDefinition =
    namespace instanceof ClassNamespace
      ? namespace.statement
      : { kind: "class", name: name.value, fields: [], methods: [], position: at.position };
  const isLibrary = namespace instanceof ClassNamespace && namespace.isLibrary;
  const classes = baseClasses(run, bases.items, at);
  const meta = metaclassOf(run, classes, cls, statement);
  if (meta && meta !== cls && meta.find("__new__") !== run.type.find("__new__"))
    return refuse("a conflicting metaclass in type.__new__() is not supported", at);
  const qualified = namespace.cells.get("__qualname__") ?? name;
  if (qualified.kind !== "str") return raise("TypeError", "type __qualname__ must be a str", at);
  const type = new ClassObject(name.value, classes, statement, isLibrary, qualified.value, meta);
  for (const [key, value] of namespace.entries()) {
    if (key.kind !== "str") return refuse("a class attribute needs a name", at);
    type.cells.set(key.value, value);
  }
  return finishClass(run, type, statement, isLibrary, keywords);
}

function finishClass(
  run: Evaluator,
  type: ClassObject,
  at: ClassDefinition,
  isLibrary: boolean,
  keywords: Arguments["keywords"],
): ClassObject {
  const { body = [] } = at;
  for (const [name, value] of type.cells) {
    if ((name === "__class_getitem__" || name === "__init_subclass__") && value.kind === "function")
      type.cells.set(name, { kind: "descriptor", role: "classmethod", callee: value });
    if (name === "__slots__") continue;
    if (at.typeParameters && (name === "__type_params__" || name === "__parameters__")) continue;
    if (!isLibrary && /^__\w+__$/.test(name) && !SPECIAL_NAMES.has(name))
      refuse(`${name} in a class is not supported`, at);
  }
  if (type.cells.has("__eq__") && !type.cells.has("__hash__")) type.cells.set("__hash__", NONE);
  const slots = type.cells.get("__slots__");
  if (slots) installSlots(run, type, slots, at);
  for (const statement of body)
    if (
      (statement.kind === "declaration" || (statement.kind === "assign" && statement.annotation)) &&
      statement.target.kind === "name"
    ) {
      if (/ClassVar|InitVar|KW_ONLY/.test(JSON.stringify(statement.annotation)))
        refuse("this annotation is not supported", statement);
      type.annotated.push(statement.target.name);
    }
  const own = (value: Value | undefined) => {
    if (value?.kind === "function") value.owner ??= type;
  };
  for (const value of type.cells.values()) {
    const wrapped = descriptorOf(value);
    own(wrapped?.callee ?? value);
    own(wrapped?.setter);
    own(wrapped?.deleter);
  }
  for (const [key, value] of [...type.cells]) {
    if (value.kind !== "instance") continue;
    try {
      run.special(value, "__set_name__", [type, str(key)], at);
    } catch (error) {
      if (!(error instanceof Raised)) throw error;
      const exc = exceptionOf(run, error);
      const note = `Error calling __set_name__ on '${typeName(value).slice(0, 100)}' instance ${quoted(key)} in '${type.name.slice(0, 100)}'`;
      run.callMethod(exc, "add_note", [str(note)], at);
      if (error.value) throw error;
      throw new Raised(error.exception, error.text, error.at, exc, error.args, error.describe);
    }
  }
  for (const base of type.bases) run.heap.set(base.subclasses, String(type.cells.born), type);
  const inherited = type.order.slice(1).find(({ cells }) => cells.has("__init_subclass__"));
  if (inherited || keywords.size) {
    const hook = (inherited ?? run.object).cells.get("__init_subclass__")!;
    const method = descriptorOf(hook);
    run.call(method?.callee ?? hook, { values: method?.role === "staticmethod" ? [] : [type], keywords }, at);
  }
  return type;
}

/** Python chooses the most derived compatible metaclass before executing the body. */
function metaclassOf(
  run: Evaluator,
  bases: readonly ClassObject[],
  explicit: Value | undefined,
  at: ClassDefinition,
): ClassObject | undefined {
  let found = explicit === run.builtins.get("type") ? undefined : explicit;
  if (found && (found.kind !== "class" || !found.order.includes(run.type)))
    return refuse("only a class that extends 'type' is supported as a metaclass", at);
  for (const { metaclass } of bases) {
    if (!metaclass || found?.order.includes(metaclass)) continue;
    if (found && !metaclass.order.includes(found))
      return raise(
        "TypeError",
        "metaclass conflict: the metaclass of a derived class must be a (non-strict) subclass of the metaclasses of all its bases",
        at,
      );
    found = metaclass;
  }
  if (!found) return undefined;
  const other = ["__call__", "__setattr__", "__getattr__"].find((name) => found.find(name));
  return other ? refuse(`a metaclass with ${other} is not supported`, at) : found;
}
