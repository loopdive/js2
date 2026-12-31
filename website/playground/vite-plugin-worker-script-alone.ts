// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { Plugin, Rollup } from "vite";

/** The modules that load with the entries. None where nothing loads later: then one script is enough. */
function alwaysLoaded({ getModuleIds, getModuleInfo }: Rollup.ManualChunkMeta): ReadonlySet<string> {
  const modules = [...getModuleIds()].map((id) => getModuleInfo(id)!);
  if (modules.every(({ dynamicallyImportedIds }) => dynamicallyImportedIds.length === 0)) return new Set();
  const found = new Set(modules.filter(({ isEntry }) => isEntry).map(({ id }) => id));
  for (const id of found) for (const imported of getModuleInfo(id)!.importedIds) found.add(imported);
  return found;
}

/**
 * (#10567) Keeps what a worker always loads out of the worker's own script if chunks that load later need it, too.
 * Safari loads that script a second time when a chunk imports it: the compiler was there twice, and one copy did not
 * know the errors of the other.
 */
export function workerScriptAlone(): Plugin {
  return {
    name: "worker-script-alone",
    apply: "build",
    outputOptions(options) {
      let always: ReadonlySet<string> | undefined;
      return {
        ...options,
        manualChunks(id, graph) {
          always ??= alwaysLoaded(graph);
          return always.has(id) && !graph.getModuleInfo(id)!.isEntry ? "always-loaded" : undefined;
        },
      };
    },
  };
}
