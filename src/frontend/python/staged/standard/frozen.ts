// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Source-backed frozen modules use the same staged compiler as ordinary imports. */
import { FROZEN, FROZEN_SOURCES } from "../../../../stdlib/generated/python-frozen.js";
import { refuse } from "../../diagnostics.js";
import type { Node } from "../../syntax.js";
import type { Evaluator } from "../evaluator.js";
import type { FindModule } from "../program.js";
import { cInteger } from "../indices.js";
import { isKnownTrue } from "../operators.js";
import { bool, Cells, ListObject, NONE, str, tuple, type Builtin, type ModuleObject, type Value } from "../values.js";

const directory = "/python/lib/python3.14/";
const loaders = new WeakMap<ModuleObject, readonly Value[]>();

// The override belongs to the interpreter, even if sys.modules loses _imp.
// Keeping it in a cell also lets a failed speculative evaluation roll it back.
export class FrozenImports {
  private readonly settings = new Cells();
  enabled(name: string) {
    const row = FROZEN.get(name);
    if (!row) return false;
    const value = this.settings.get("enabled");
    return row.bootstrap || !value || (value.kind === "bool" && value.value);
  }

  resolve(name: string, find: FindModule) {
    const row = FROZEN.get(name);
    if (!row) return find(name);
    const frozen = this.enabled(name);
    if (!frozen && row.original !== name) return find(name);
    const file = sourcePath(name, row.original, row.package);
    const text = FROZEN_SOURCES.get(file);
    const bundled = text === undefined ? undefined : { name: file, text };
    return frozen ? (bundled ?? find(name)) : (find(name) ?? bundled);
  }

  install(run: Evaluator, cells: Cells) {
    const define = (name: string, call: Builtin["call"]) => run.heap.set(cells, name, { kind: "builtin", name, call });
    define("_set_override", ({ values: [mode] }, at) => {
      if (!mode) return refuse("missing frozen module override", at);
      run.heap.set(this.settings, "enabled", bool(cInteger(run, mode, at) >= 0));
      return NONE;
    });
    define("_names", () => new ListObject([...FROZEN.keys()].filter((name) => this.enabled(name)).map(str)));
    define("_info", ({ values: [key, withData] }, at) => {
      const name = key?.kind === "instance" ? key.strValue : key;
      if (name?.kind !== "str") return refuse("a frozen import needs a known module name", at);
      if (!this.enabled(name.value)) return NONE;
      if (withData && isKnownTrue(run, withData, at))
        return refuse("marshalled frozen module data is not supported", at);
      const row = FROZEN.get(name.value)!;
      return tuple([NONE, bool(row.package), row.original === null ? NONE : str(row.original)]);
    });
  }
}

function sourcePath(name: string, original: string | null, pkg: boolean) {
  if (original === null) return "<frozen " + name + ">";
  if (original.startsWith("<")) return name.replaceAll(".", "/") + ".py";
  return original.replaceAll(".", "/") + (pkg && name === original ? "/__init__.py" : ".py");
}

/** Freeze the loader choice at import, even if the override is restored before inspection. */
export function rememberLoader(module: ModuleObject, frozen: boolean) {
  const name = module.name;
  const row = FROZEN.get(name);
  if (!row) return;
  const original = frozen ? row.original : name;
  const path = sourcePath(name, original, row.package);
  const supplied = !frozen && module.origin === "program" && module.fileName !== path;
  const file = supplied ? (module.cells.get("__file__") ?? NONE) : original === null ? NONE : str(directory + path);
  if (file.kind === "str") module.cells.set("__file__", file);
  if (row.package) {
    module.cells.set("__package__", str(name));
    module.cells.set(
      "__path__",
      new ListObject(
        original === name && file.kind === "str" ? [str(file.value.slice(0, file.value.lastIndexOf("/")))] : [],
      ),
    );
  }
  loaders.set(module, [str(name), file, bool(row.package), original === null ? NONE : str(original), bool(frozen)]);
}

/** Avoid importing importlib recursively while its own bootstrap is running. */
export function loaderAttribute(run: Evaluator, module: ModuleObject, name: string, at: Node): Value | undefined {
  const values = loaders.get(module);
  if (!values) return;
  const helper =
    run.importModule("_imp", at).cells.get("_module_spec") ?? refuse("missing module spec constructor", at);
  const spec = run.call(helper, { values, keywords: new Map() }, at);
  if (spec.kind !== "instance") return refuse("invalid module spec", at);
  run.heap.set(module.cells, "__spec__", spec);
  run.heap.set(module.cells, "__loader__", spec.cells.get("loader")!);
  return module.cells.get(name);
}
