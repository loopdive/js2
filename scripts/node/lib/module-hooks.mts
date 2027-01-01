// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { specifierOf } from "../../../src/node/library/module-statements.ts";
import { requestedType } from "../../../src/shared/requested-module.ts";
import { dataModule } from "../../../src/node/resolve/data-url.ts";
import { provides } from "./program.mts";
import type { LinkedModule } from "./es-modules.mts";
import { own } from "../../../src/node/library/library-text.ts";
import type { NodeLibrary } from "./lib-source.mts";
import { declarations } from "./package-resolution.mts";
import type { StartupOptions } from "./startup-options.mts";

export const HOOKS = "internal/modules/customization_hooks";
export const META = "internal/modules/esm/initialize_import_meta";
export const HOOK_MODULES = [HOOKS, "module", "url", "buffer"];
export const canLinkHooks = (library: NodeLibrary) =>
  !!library.file(META, true) && HOOK_MODULES.every((id) => provides(library, id));
export const textCandidate = (file: string) => !file.startsWith("data:") && !/\.(?:[cm]?js|json)$/.test(file);

export function hookStartup(library: NodeLibrary, startup: StartupOptions) {
  const parent = startup.values["--experimental-import-meta-resolve"] === true;
  const factory = declarations(library, META, ["createImportMetaResolve"], new Set());
  return `
${factory}
const loader = ${own(library, "module-hooks")}(runtime, runtime.builtin("${HOOKS}"));
export function resolveFor(url) {
  return createImportMetaResolve(url, loader, ${parent});
}
`;
}

const urlOf = (file: string) => (file.startsWith("data:") ? file : pathToFileURL(file).href);

/** Describe a dynamic request and the static requests it must link before evaluation.
 * A back edge is resolved again, but the guest loads each URL and type once. */
export function hookPlan(
  imports: ReadonlyMap<string, LinkedModule>,
  caller: string,
  name: string,
  file: string,
  type: string,
) {
  const edges: object[] = [];
  const seen = new Set<string>();
  function visit(parent: string, specifier: string, file: string, type: string) {
    const module = imports.get(file);
    const url = urlOf(file);
    const data = file.startsWith("data:") ? dataModule(new URL(file)) : undefined;
    const format = module
      ? "module"
      : data?.format === "json" || file.endsWith(".json")
        ? "json"
        : textCandidate(file)
          ? "text"
          : "commonjs";
    const expected = format === "json" && type === "javascript" ? "module" : format;
    const source = module?.source.text ?? (data?.format === "json" ? data.text : readFileSync(file, "utf8"));
    const edge = { parentURL: urlOf(parent), specifier, url, type, format, expected, source, last: edges.length };
    edges.push(edge);
    if (!module || seen.has(file)) return;
    seen.add(file);
    for (const { declaration, target } of module.requests) {
      const request = specifierOf(declaration);
      if ("file" in target) visit(file, request, target.file, requestedType(declaration.moduleSpecifier!));
      else
        edges.push({
          parentURL: url,
          specifier: request,
          url: "node:" + target.builtin,
          type: "javascript",
          format: "builtin",
          expected: "builtin",
          source: null,
          last: edges.length,
        });
    }
    edge.last = edges.length - 1;
  }
  visit(caller, name, file, type);
  return JSON.stringify(edges);
}
