// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** `import` and `from … import`: which module a name means, and what of it the importing code gets. */
import { refuse } from "../diagnostics.js";
import type { ImportedNames, Node, StatementOf } from "../syntax.js";
import { attributeOrNone, findAttribute, requirePresent } from "./attributes.js";
import type { Call } from "./builtins.js";
import { raise } from "./errors.js";
import type { Evaluator } from "./evaluator.js";
import type { FileScope, Scope } from "./scope.js";
import { isInC } from "./standard/names.js";
import { type Cells, ListObject, type ModuleObject, str, type Value } from "./values.js";

/** Files live under the virtual root and keep their paths across chdir. */
export function moduleLocation(cells: Cells, fileName: string, isPackage: boolean): void {
  if (!fileName || fileName.startsWith("<")) return;
  const file = fileName.startsWith("/") ? fileName : "/" + fileName;
  cells.set("__file__", str(file));
  if (isPackage) cells.set("__path__", new ListObject([str(file.slice(0, file.lastIndexOf("/")) || "/")]));
}

export const parentOf = (module: string): string => module.slice(0, Math.max(module.lastIndexOf("."), 0));

/** The package whose modules `.name` means in the module `name`, which `file` holds, or a folder without code. */
export const packageOf = (name: string, file: string): string =>
  /((^|[/\\])__init__\.py|\/)$/.test(file) ? name : parentOf(name);

export function runImport(
  run: Evaluator,
  scope: Scope,
  { module, local, bindRoot, ...at }: StatementOf<"import">,
): void {
  const imported = run.importModule(module, at);
  const [first] = module.split(".") as [string];
  bind(run, scope, local ?? first, local && !bindRoot ? imported : run.importModule(first, at));
}

export function runFrom(run: Evaluator, scope: Scope, at: ImportedNames): void {
  const module = run.importModule(absolute(at.module, scope.module, at), at);
  // Python's own code does without these.
  if (module.origin === "absent" && isInC(module.name)) raise("ImportError", `No module named '${module.name}'`, at);
  for (const { name, local, position } of at.names)
    if (name === "*")
      for (const each of publicNames(run, module, at)) bind(run, scope, each, partOf(run, module, each, at));
    else bind(run, scope, local, partOf(run, module, name, { position }));
}

/** What `module` holds under `name`, or else its module of that name. */
function partOf(run: Evaluator, module: ModuleObject, name: string, at: Node): Value {
  const found = module.origin === "absent" ? undefined : attributeOrNone(run, module, name, at, findAttribute);
  if (found) requirePresent(run, found, at);
  return (
    found ??
    run.findModule(`${module.name}.${name}`, at) ??
    raise("ImportError", `cannot import name '${name}' from '${module.name}' (${module.fileName})`, at)
  );
}

/** What `from module import *` takes. */
function publicNames(run: Evaluator, module: ModuleObject, at: Node): readonly string[] {
  if (module.origin === "absent") refuse(`the module '${module.name}' is not supported`, at);
  const all = module.cells.get("__all__");
  if (!all) return [...module.cells.keys()].filter((name) => !name.startsWith("_"));
  return run
    .iterate(all, at)
    .map((name) => (name.kind === "str" ? name.value : refuse("this __all__ is not supported", at)));
}

/** The module that `name` means in `file`: a first dot stands for its package, each further one for the one around that. */
function absolute(name: string, { packageName }: FileScope, at: Node): string {
  const [dots] = /^\.*/.exec(name)!;
  if (!dots) return name;
  if (!packageName) raise("ImportError", "attempted relative import with no known parent package", at);
  const parts = packageName.split(".");
  if (dots.length > parts.length) raise("ImportError", "attempted relative import beyond top-level package", at);
  const inside = parts.slice(0, parts.length + 1 - dots.length).join(".");
  return name === dots ? inside : `${inside}.${name.slice(dots.length)}`;
}

const bind = (run: Evaluator, scope: Scope, name: string, value: Value): void => scope.assign(run.heap, name, value);

/** __import__ with an absolute name and an optional star fromlist, as used by encodings. */
export const importByName: Call = (run, [module], at, keywords) => {
  const level = keywords.get("level");
  if (level && (level.kind !== "int" || level.value !== 0))
    return refuse("only absolute imports are supported here", at);
  const from = keywords.get("fromlist");
  const parts = from && from.kind !== "none" ? run.iterate(from, at) : [];
  if (parts.length && (parts.length !== 1 || parts[0]?.kind !== "str" || parts[0].value !== "*"))
    return refuse("this fromlist is not supported", at);
  if (module?.kind !== "str" || !/^\w+(?:\.\w+)*$/.test(module.value))
    return refuse("expected an absolute module name", at);
  const path = module.value;
  const loaded = run.importModule(path, at);
  if (loaded.origin === "absent") return refuse(`the module '${path}' is not supported`, at);
  if (parts.length && loaded.cells.has("__all__"))
    return refuse("a star import with __all__ is not supported here", at);
  return parts.length ? loaded : run.importModule(path.split(".")[0]!, at);
};
