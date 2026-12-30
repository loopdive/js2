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

/** A pure createRequire import does not need the public module registry. */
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

/** Each CommonJS wrapper has its own base URL, even though all are emitted into START. */
export type DynamicLinks = Map<ts.CallExpression, Map<string, string>>;
function importSites(sites: DynamicLinks, keys: ReadonlyMap<string, string>, links: Record<string, string>) {
  const edits = new Map<ts.SourceFile, ReturnType<typeof replacement>[]>();
  const functions: string[] = [];
  for (const [call, targets] of sites) {
    const source = call.getSourceFile();
    const changes = edits.get(source) ?? [];
    edits.set(source, changes);
    const cases: string[] = [];
    for (const [name, file] of targets) {
      const key = keys.get(file)!;
      links[key] = key;
      const literal = JSON.stringify(key);
      if (ts.isStringLiteralLike(call.arguments[0]!)) changes.push(replacement(call.arguments[0]!, literal));
      else cases.push(`if (name === ${JSON.stringify(name)}) return import(${literal});`);
    }
    if (!cases.length) continue;
    // Replace just the keyword. Evaluation stays at the call site and ToString failures reject.
    const fn = freshName(source, "__node_import_" + functions.length);
    changes.push(replacement(call.expression, fn));
    functions.push(`function ${fn}(value) {
  try {
    const name = \`\${value}\`;
    ${cases.join("\n    ")}
    return runtime.missing(name);
  } catch (error) { return Promise.reject(error); }
}`);
  }
  const wrappers = new Map([...edits].map(([source, changes]) => [source.fileName, applyEdits(source.text, changes)]));
  return { wrappers, helpers: functions.join("\n") };
}

export function modulesOnNodeLibrary(
  library: NodeLibrary,
  graph: RequireGraph,
  main: string,
  parts: NodeParts,
  given: GivenFiles,
  imports: Imports,
  dynamic: DynamicLinks = new Map(),
) {
  const modules = new Map([...imports.keys()].map((file, i) => [file, `./es${i}.mjs`]));
  const links: Record<string, string> = Object.create(null);
  const { wrappers, helpers } = importSites(dynamic, modules, links);
  const start = programOnNodeLibrary(graph, main, parts, given, { keys: modules, wrappers });
  const entry = modules.has(main) ? `import "${modules.get(main)}";\n` : "";
  const files: Record<string, string> = {
    [START]: `${helpers}\nexport const runtime = ${start}`,
    [ENTRY]: `${NODE}${entry}runtime.finish();`,
  };
  const projectResolutions: ProjectModuleResolutions = { [START]: links };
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
  // Only the static closure reserves CommonJS records before entry. Lazy imports
  // must not populate require.cache until the guest actually imports them.
  const eager = new Set([main]);
  for (const file of eager)
    for (const { target } of imports.get(file) ?? [])
      if ("file" in target && modules.has(target.file)) eager.add(target.file);
  const linked = new Set<string>();
  for (const [id, { key, builtin, requests }] of facades) {
    const registry = builtin && id === "module";
    if (registry && requests.every(importsCreator)) {
      files[key] = NODE + "export const createRequire = runtime.createRequire;";
    } else {
      const seen = new Set<string>();
      const names = new Set(builtin ? builtinNames(library, id, requests) : commonNames(graph, id, seen));
      if (registry) names.add("createRequire");
      if (requests.some((request) => eager.has(request.getSourceFile().fileName)))
        for (const file of seen) linked.add(file);
      const load = key.replace("imports", "load");
      const value = `runtime.${builtin ? "builtin" : "commonJS"}(${JSON.stringify(id)})`;
      files[load] =
        NODE +
        `export function __cjs_load(){ return ${registry ? "Object.assign(" + value + ", {createRequire: runtime.createRequire})" : value}; }`;
      files[key] = commonJsFacade(load, names, !builtin);
    }
  }
  if (linked.size) files[START] += `runtime.link(${JSON.stringify([...linked])});\n`;
  return { files, entryKey: ENTRY, projectResolutions };
}
