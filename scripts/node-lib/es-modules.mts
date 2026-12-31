// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Static ES imports on the same instance of Node that loads a program's CommonJS files. */
import { readFileSync, realpathSync, statSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { ProjectModuleResolutions } from "../../src/checker/multi-file-paths.ts";
import { cjsExportNames } from "../../src/cjs-export-names.ts";
import { applyEdits, commonJsFacade, freshName, replacement } from "../../src/cjs-module-loader.ts";
import {
  elementMember,
  namedElements,
  specifierOf,
  takesNamespace,
  type ModuleStatement,
} from "../../src/node-library/module-statements.ts";
import { isImportMeta } from "../../src/shared/new-target-reads.ts";
import { ts } from "../../src/ts-api.ts";
import {
  programOnNodeLibrary,
  type GivenFiles,
  type NodeParts,
  type RequireGraph,
  type RequireTarget,
} from "./commonjs.mts";
import type { NodeLibrary } from "./lib-source.mts";
import { providedMembers } from "./program.mts";

/** An import and a require in the same file can resolve the same text differently. */
export interface ImportLink {
  readonly declaration: ModuleStatement;
  readonly target: RequireTarget;
}

type Imports = ReadonlyMap<string, readonly ImportLink[]>;

/** The built-in for an ES module that makes require. Other parts of node:module need the full Node loader. */
export function importsCreator(node: ModuleStatement): boolean {
  if (!ts.isImportDeclaration(node) || node.importClause?.name || takesNamespace(node)) return false;
  const names = namedElements(node);
  return names.length > 0 && names.every((name) => elementMember(name) === "createRequire");
}

/** Node resolves relative ES requests as URLs. Directory indexes and inferred extensions are for require only. */
export function importedFile(file: string, specifier: string): string | undefined {
  if (!/^(?:\.\.?\/|\/|file:)/.test(specifier)) return undefined;
  try {
    const url = new URL(specifier, pathToFileURL(file));
    if (url.href.includes("?") || url.href.includes("#")) return undefined;
    const path = fileURLToPath(url);
    if (!/\.(?:[cm]?js|json)$/.test(path) || !statSync(path).isFile()) return undefined;
    return realpathSync(path);
  } catch {
    return undefined;
  }
}

function parse(file: string) {
  return ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
}

/** One object for each file, including for two reads in different functions. */
function moduleSource(file: string, main: string): string {
  const source = parse(file);
  if (!source.text.includes("import")) return source.text;
  const meta = freshName(source, "__node_meta");
  const edits: ReturnType<typeof replacement>[] = [];
  const visit = (node: ts.Node) => {
    if (isImportMeta(node)) edits.push(replacement(node, meta));
    else ts.forEachChild(node, visit);
  };
  visit(source);
  if (!edits.length) return source.text;
  const values = { url: pathToFileURL(file).href, dirname: dirname(file), filename: file, main: file === main };
  const body = applyEdits(source.text, edits).replace(/^#!.*/, "");
  return `const ${meta} = { __proto__: null, ...${JSON.stringify(values)} };\n${body}`;
}

/** Follow a CommonJS re-export only along the require edge that the program itself will use. */
function commonNames(graph: RequireGraph, file: string, seen: Set<string>): Set<string> {
  if (seen.has(file) || file.endsWith(".json")) return new Set();
  seen.add(file);
  const { names, reexports } = cjsExportNames(parse(file));
  const result = new Set(names);
  for (const specifier of reexports) {
    const target = graph.get(file)?.get(specifier);
    if (target && "file" in target) for (const name of commonNames(graph, target.file, seen)) result.add(name);
  }
  return result;
}

const ENTRY = "./test.js";
const START = "./start.js";
const NODE = `import { runtime } from "${START}";\n`;

/** Reading an unrelated built-in getter can load an entire module, or ask for an unavailable host service. */
function builtinNames(library: NodeLibrary, id: string, requests: readonly ModuleStatement[]) {
  const names = providedMembers(library, id)!;
  if (requests.some(takesNamespace)) return names;
  const wanted = new Set(requests.flatMap((request) => namedElements(request).map(elementMember)));
  return names.filter((name) => wanted.has(name));
}

export function modulesOnNodeLibrary(
  library: NodeLibrary,
  graph: RequireGraph,
  main: string,
  parts: NodeParts,
  given: GivenFiles,
  imports: Imports,
) {
  const modules = new Map([...imports.keys()].map((file, i) => [file, `./es${i}.mjs`]));
  const start = programOnNodeLibrary(graph, main, parts, given, new Set(modules.keys()));
  const files: Record<string, string> = {
    [START]: `export const runtime = ${start}`,
    [ENTRY]: `${NODE}import "${modules.get(main)}";\nruntime.finish();`,
  };
  const projectResolutions: ProjectModuleResolutions = {};
  const facades = new Map<string, { key: string; builtin: boolean; requests: ModuleStatement[] }>();
  for (const [file, requests] of imports) {
    const key = modules.get(file)!;
    files[key] = moduleSource(file, main);
    const links: Record<string, string> = Object.create(null);
    for (const { declaration, target } of requests) {
      const name = specifierOf(declaration);
      if ("file" in target && modules.has(target.file)) {
        links[name] = modules.get(target.file)!;
        continue;
      }
      const builtin = "builtin" in target;
      const id = builtin ? target.builtin : target.file;
      const facade = facades.get(id) ?? { key: `./imports${facades.size}.js`, builtin, requests: [] };
      facade.requests.push(declaration);
      facades.set(id, facade);
      links[name] = facade.key;
    }
    projectResolutions[key] = links;
  }
  const linked = new Set<string>();
  for (const [id, { key, builtin, requests }] of facades) {
    if (builtin && id === "module") {
      files[key] = NODE + "export const createRequire = runtime.createRequire;";
    } else {
      const seen = new Set<string>();
      const names = builtin ? builtinNames(library, id, requests) : commonNames(graph, id, seen);
      for (const file of seen) linked.add(file);
      const load = key.replace("imports", "load");
      files[load] =
        NODE +
        `export function __cjs_load(){ return runtime.${builtin ? "builtin" : "commonJS"}(${JSON.stringify(id)}); }`;
      files[key] = commonJsFacade(load, names, !builtin);
    }
  }
  if (linked.size) files[START] += `runtime.link(${JSON.stringify([...linked])});\n`;
  return { files, entryKey: ENTRY, projectResolutions };
}
