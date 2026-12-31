// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The definition of a class at compile time. */
import { refuse } from "../diagnostics.js";
import type { ClassDefinition, Node } from "../syntax.js";
import type { Evaluator } from "./evaluator.js";
import { raise } from "./errors.js";
import { evaluate } from "./expressions.js";
import { Scope } from "./scope.js";
import { SPECIAL } from "./operators.js";
import { runStatements } from "./statements.js";
import { descriptorOf } from "./descriptors.js";
import { type Arguments, ClassObject, DictObject, str, tuple, type Value } from "./values.js";

/** What the evaluation asks a class for. Any other name with a meaning in Python would be overlooked. */
const SPECIAL_NAMES: ReadonlySet<string> = new Set(
  [
    ..."copy new init call len bool getitem setitem delitem iter next contains getattr setattr delattr instancecheck format hash str repr neg pos invert abs int float index fspath round divmod eq ne lt le gt ge enter exit doc module qualname post_init init_subclass".split(
      " ",
    ),
    // For copies in a file, which there are none of.
    ..."getstate setstate reduce reduce_ex getnewargs".split(" "),
    "isabstractmethod",
    "subclasscheck",
    "subclasshook",
    "subclasses",
    "mro",
    ...Object.values(SPECIAL).flatMap((name) => [name, `r${name}`, `i${name}`]),
  ].map((name) => `__${name}__`),
);

function baseClasses(run: Evaluator, bases: readonly Value[], at: Node): ClassObject[] {
  const classes: ClassObject[] = [];
  for (const value of bases) {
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

export function classOf(run: Evaluator, scope: Scope, at: ClassDefinition): ClassObject {
  const bases = (at.bases ?? []).map((base) => evaluate(run, scope, base));
  const { isLibrary } = scope.module;
  const keywords = new Map((at.classKeywords ?? []).map(({ name, value }) => [name, evaluate(run, scope, value)]));
  const classes = baseClasses(run, bases, at);
  const meta = metaclassOf(run, classes, keywords.get("metaclass"), at);
  keywords.delete("metaclass");
  const name = at.declaredName ?? at.name;
  const qualified = scope.qualified(name);
  const maker = meta?.find("__new__");
  const body = (cells: Scope["cells"]) =>
    runStatements(run, new Scope(cells, scope, scope.module, "class", qualified), at.body ?? []);
  if (meta && maker && maker !== run.type.find("__new__")) {
    const namespace = new ClassNamespace(at, isLibrary);
    namespace.cells.set("__module__", scope.module.cells.get("__name__")!);
    namespace.cells.set("__qualname__", str(qualified));
    body(namespace.cells);
    const made = run.call(maker, { values: [meta, str(name), tuple(bases), namespace], keywords }, at);
    return made.kind === "class" ? made : refuse("a metaclass must return a class", at);
  }
  const type = new ClassObject(name, classes, at, isLibrary, qualified, meta);
  body(type.cells);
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
    if (name === "__slots__" && value.kind === "tuple" && !value.items.length) continue;
    if (!isLibrary && /^__\w+__$/.test(name) && !SPECIAL_NAMES.has(name))
      refuse(`${name} in a class is not supported`, at);
  }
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
  const other = ["__init__", "__call__", "__setattr__", "__getattr__"].find((name) => found.find(name));
  return other ? refuse(`a metaclass with ${other} is not supported`, at) : found;
}
