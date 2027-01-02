// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Module namespaces are live across reinitialization. Types.ModuleType does not publish to sys.modules. */
import { refuse } from "../diagnostics.js";
import type { Node } from "../syntax.js";
import { annotationsOf } from "./deferred.js";
import { namespaceValue } from "./builtin-namespace.js";
import { raise } from "./errors.js";
import type { Evaluator } from "./evaluator.js";
import { loaderAttribute } from "./standard/frozen.js";
import { type Arguments, Cells, ModuleObject, NONE, str, typeName, type Value } from "./values.js";

const doc = "Create a module object.\n\nThe name must be a string; the optional doc argument can have any type.";
const created = new WeakSet<ModuleObject>();

export function createModule(
  run: Evaluator,
  { values, keywords }: Arguments,
  at: Node,
  existing?: ModuleObject,
): ModuleObject {
  const count = values.length + keywords.size;
  if (count > 2) return raise("TypeError", "module() takes at most 2 arguments (" + count + " given)", at);
  const name = values[0] ?? keywords.get("name");
  if (!name) return raise("TypeError", "module() missing required argument 'name' (pos 1)", at);
  if (name.kind === "dynamic") return refuse("module() needs a known name", at);
  if (name.kind !== "str")
    return raise(
      "TypeError",
      "module() argument 'name' must be str, not " + (name.kind === "none" ? "None" : typeName(name)),
      at,
    );
  for (const key of keywords.keys()) {
    const pos = ["name", "doc"].indexOf(key);
    if (pos < 0) return raise("TypeError", "module() got an unexpected keyword argument '" + key + "'", at);
    if (pos < values.length)
      return raise(
        "TypeError",
        "argument for module() given by name ('" + key + "') and position (" + (pos + 1) + ")",
        at,
      );
  }
  const module = existing ?? allocate(name.value);
  run.heap.set(module.cells, "__name__", name);
  run.heap.set(module.cells, "__doc__", values[1] ?? keywords.get("doc") ?? NONE);
  for (const field of ["__package__", "__loader__", "__spec__"]) run.heap.set(module.cells, field, NONE);
  return module;
}

function allocate(name: string): ModuleObject {
  const module = new ModuleObject(name, new Cells(), "program");
  created.add(module);
  return module;
}

export function moduleTypeAttribute(run: Evaluator, name: string): Value | undefined {
  if (name === "__doc__") return str(doc);
  if (name === "__new__")
    return {
      kind: "builtin",
      name,
      call({ values }, at) {
        if (values[0] !== run.intrinsicType("module"))
          return raise("TypeError", "module.__new__() requires the module type", at);
        return allocate("");
      },
    };
  if (name === "__init__")
    return {
      kind: "builtin",
      name,
      call({ values: [module, ...values], keywords }, at) {
        if (module?.kind !== "module") return raise("TypeError", "expected a module", at);
        createModule(run, { values, keywords }, at, module);
        return NONE;
      },
    };
  return undefined;
}

export function moduleLabel(module: ModuleObject): string {
  const name = module.cells.get("__name__");
  const value = name?.kind === "str" ? name.value : created.has(module) ? undefined : module.name;
  return value === undefined ? "module" : "module '" + value + "'";
}

export function createdModuleRepr(run: Evaluator, module: ModuleObject, at: Node) {
  if (!created.has(module)) return;
  const repr = run.importModule("_frozen_importlib", at).cells.get("_module_repr") ?? refuse("missing module repr", at);
  const text = run.call(repr, { values: [module], keywords: new Map() }, at);
  return text.kind === "str" ? text : refuse("invalid module repr", at);
}

// The loader and decorators publish optional metadata directly into the namespace.
export const moduleMetadata = new Set(["__file__", "__path__", "__wrapped__", "__test__"]);

/** PEP 562. Only the bundled libraries have implicit submodules here. */
export function moduleAttribute(run: Evaluator, module: ModuleObject, name: string, at: Node): Value | undefined {
  if (module.origin === "absent") return refuse("the module '" + module.name + "' is not supported", at);
  if (name === "__dict__") return module.dict;
  const own =
    module.name === "builtins" && module.origin === "library"
      ? namespaceValue(run, module.dict, name, at)
      : module.cells.get(name);
  if (own) return own;
  if (created.has(module)) {
    if (name === "__doc__") return str(doc);
    if (name === "__init__")
      return {
        kind: "builtin",
        name,
        self: module,
        call(args, site) {
          createModule(run, args, site, module);
          return NONE;
        },
      };
  }
  if (name === "__annotations__") return annotationsOf(run, module, at);
  if (name === "__annotate__") {
    run.heap.set(module.cells, name, NONE);
    return NONE;
  }
  if (name === "__name__" && module.origin === "library") return str(module.name);
  if (name === "__spec__" || name === "__loader__") {
    const value = loaderAttribute(run, module, name, at);
    if (value) return value;
  }
  const part = module.origin === "library" ? run.partOf(module, name, at) : undefined;
  if (part) return part;
  const fallback = module.cells.get("__getattr__");
  if (
    moduleMetadata.has(name) &&
    module.origin === "library" &&
    fallback?.kind === "function" &&
    fallback.scope.module.cells === module.cells
  )
    return undefined;
  return fallback && run.call(fallback, { values: [str(name)], keywords: new Map() }, at);
}
