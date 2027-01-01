// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { type ModuleConsumer, ModuleConsumers } from "../../../src/node/commonjs/cjs-loader-bindings.ts";
import { requireFactory } from "../../../src/node/commonjs/cjs-require-factory.ts";
import type { RequestContext } from "../../../src/node/commonjs/cjs-request-values.ts";
import { mayExportRequire } from "../../../src/node/commonjs/cjs-wrapper-names.ts";
import { specifierOf } from "../../../src/node/library/module-statements.ts";
import type { ts } from "../../../src/ts-api.ts";
import type { RequireGraph } from "../lib/commonjs.mts";
import type { LinkedModule } from "../lib/es-modules.mts";

/** Inspect the resolved edges only for programs that export a wrapper.
 * An ES import and a require in the same file may select different packages. */
function consumersOf(
  files: RequireGraph,
  modules: ReadonlyMap<string, LinkedModule>,
  sources: ReadonlyMap<string, ts.SourceFile>,
) {
  const consumers = new Map<string, ModuleConsumer>();
  for (const [file, targets] of files) {
    const source = sources.get(file);
    if (!source) continue;
    const module = modules.get(file);
    const loads = [];
    if (module) {
      for (const { declaration, target } of module.requests)
        if ("file" in target) loads.push({ specifier: specifierOf(declaration), target: target.file });
    } else {
      for (const [specifier, target] of targets)
        if ("file" in target && !target.denied) loads.push({ specifier, target: target.file });
    }
    consumers.set(file, { source, startsAsCommonJs: !module, loads });
  }
  return new ModuleConsumers(consumers);
}

/** A wrapper's require keeps its original parent across aliases and re-exports. */
export function exportedRequire(source: ts.SourceFile, context: RequestContext) {
  if (!mayExportRequire(source)) return;
  // Only the original wrapper has a real parent here. Created loaders
  // are handled separately by the runner's createRequire analysis.
  const factory = requireFactory(source, context, true, () => undefined);
  if (factory?.wrapper) return { wrapper: factory.wrapper, exports: factory.exports, collect: factory.collect };
}

export type ExportedRequire = NonNullable<ReturnType<typeof exportedRequire>>;

export function* forwardedLoads(
  factories: readonly ExportedRequire[],
  files: RequireGraph,
  modules: ReadonlyMap<string, LinkedModule>,
  sources: ReadonlyMap<string, ts.SourceFile>,
) {
  const consumers = consumersOf(files, modules, sources);
  for (const { wrapper, exports, collect } of factories) {
    // The factory has seen the owner's direct calls already. The sets
    // grow monotonically, even when re-exports form a cycle.
    const count = wrapper.loads.size;
    wrapper.searches.length = 0;
    consumers.collect(wrapper.parent, exports, collect);
    for (const specifier of [...wrapper.loads].slice(count))
      yield { file: wrapper.parent, reference: { specifier, required: true, conditional: true } };
  }
}
