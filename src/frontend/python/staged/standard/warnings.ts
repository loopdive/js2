// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** CPython's global warnings context for a single-threaded evaluator. */
import { WARNING_CODE, LINE_CACHE } from "../../../../stdlib/generated/python-warnings.js";
import type { Node } from "../../syntax.js";
import type { Evaluator } from "../evaluator.js";
import { str, type Builtin, type ModuleObject } from "../values.js";
import { refuse } from "../../diagnostics.js";

export function installWarnings(run: Evaluator, module: ModuleObject, sources: ReadonlyMap<string, string>): void {
  if (module.name === "warnings") {
    module.cells.set("_warning_site", {
      kind: "builtin",
      name: "_warning_site",
      call: ({ values }, node) => run.warningSite(values, node),
    });
  } else if (module.name === "linecache") {
    const source: Builtin = {
      kind: "builtin",
      name: "_source",
      call: ({ values: [file] }, at) =>
        file?.kind === "str" ? str(sources.get(file.value) ?? "") : refuse("linecache needs a known file name", at),
    };
    module.cells.set(source.name, source);
  }
}

// A supplied filename can be relative to the import root, even after chdir.
// Let CPython handle loaders and the writable guest filesystem in all other cases.
export const LINECACHE =
  LINE_CACHE +
  `
_update_file = updatecache
def updatecache(filename, module_globals=None):
    if module_globals is not None and not isinstance(module_globals, dict):
        raise TypeError("module_globals must be a dict")
    source = _source(filename)
    if not source:
        return _update_file(filename, module_globals)
    lines = source.splitlines(True)
    if not lines[-1].endswith("\\n"):
        lines[-1] += "\\n"
    cache[filename] = (len(source), None, lines, filename)
    return lines
`;

export function deprecate(run: Evaluator, message: string, at: Node): void {
  run.callMethod(run.importModule("warnings", at), "warn", [str(message), run.builtins.get("DeprecationWarning")!], at);
}

export const WARNINGS =
  `
import warnings as _wm
_use_context = False
_filters_version = 1

class _GlobalContext:
    log = None
    def __enter__(self):
        return self
    def __exit__(self, *exc):
        return False

_lock = _GlobalContext()
def _get_context():
    return _lock

def _get_filters():
    return _wm.filters

` +
  WARNING_CODE +
  "\n_setup_defaults()\n";
