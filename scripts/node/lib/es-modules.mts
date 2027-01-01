// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Static and dynamic ES imports on the same instance of Node that loads a program's CommonJS files. */
import { readFileSync, realpathSync, statSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { ProjectModuleResolutions } from "../../../src/checker/multi-file-paths.ts";
import { cjsExportNames } from "../../../src/node/commonjs/cjs-export-names.ts";
import {
  applyEdits,
  commonJsFacade,
  esModuleInterop,
  esModuleLoader,
  freshName,
  replacement,
  type TextEdit,
} from "../../../src/node/commonjs/cjs-module-loader.ts";
import {
  elementMember,
  namedElements,
  specifierOf,
  takesNamespace,
  type ModuleStatement,
} from "../../../src/node/library/module-statements.ts";
import { importFailureSource, rejectionArguments } from "../../../src/node/resolve/node-dynamic-imports.ts";
import type { LocalTarget } from "../../../src/node/resolve/node-import-target.ts";
import { suspendsAtAwait } from "../../../src/ir/async/generator-selection.ts";
import { directExportNames } from "../../../src/resolve/module-specifiers.ts";
import { dataModule } from "../../../src/node/resolve/data-url.ts";
import { jsonInitializer } from "../../../src/shared/json-initializer.ts";
import { requestedType } from "../../../src/shared/requested-module.ts";
import { moduleFile, typedModuleSource, typedModuleName } from "../../../src/shared/contracts/typed-module.ts";
import { isImportMeta } from "../../../src/shared/new-target-reads.ts";
import { ts } from "../../../src/ts-api.ts";
import {
  fileWrapper,
  programOnNodeLibrary,
  type GivenFiles,
  type NodeParts,
  type RequireGraph,
  type RequireTarget,
} from "./commonjs.mts";
import type { NodeLibrary } from "./lib-source.mts";
import { hookPlan, hookStartup, textCandidate } from "./module-hooks.mts";
import { asyncModuleError } from "./package-resolution.mts";
import { providedMembers } from "./program.mts";

/** An import and a require in the same file can resolve the same text differently. */
interface ImportLink {
  readonly declaration: ModuleStatement;
  readonly target: RequireTarget;
}

export interface LinkedModule {
  readonly source: ts.SourceFile;
  readonly requests: ImportLink[];
  required?: boolean;
}

type Imports = ReadonlyMap<string, LinkedModule>;

/** The static closure of an ES module excludes dynamic import and require.
 * Cycles share the same visited set. */
export function staticClosure(imports: Imports, root: string) {
  const seen = new Set([root]);
  for (const file of seen)
    for (const { target } of imports.get(file)?.requests ?? [])
      if ("file" in target && imports.has(target.file)) seen.add(target.file);
  return seen;
}

/** A pure createRequire import does not need the public module registry. */
export function importsCreator(node: ModuleStatement): boolean {
  if (!ts.isImportDeclaration(node) || node.importClause?.name || takesNamespace(node)) return false;
  const names = namedElements(node);
  return names.length > 0 && names.every((name) => elementMember(name) === "createRequire");
}

/** Node resolves relative ES requests as URLs. Directory indexes and inferred extensions are for require only. */
export function importedFile(file: string, specifier: string, hooks = false): string | undefined {
  if (!/^(?:\.\.?\/|\/|file:)/.test(specifier)) return undefined;
  try {
    const url = new URL(specifier, pathToFileURL(file));
    if (url.href.includes("?") || url.href.includes("#")) return undefined;
    const path = fileURLToPath(url);
    if ((!/\.(?:[cm]?js|json)$/.test(path) && !(hooks && textCandidate(path))) || !statSync(path).isFile())
      return undefined;
    return realpathSync(path);
  } catch {
    return undefined;
  }
}

function parse(file: string) {
  return ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
}

/** One object for each file, including for two reads in different functions. */
function moduleSource(
  source: ts.SourceFile,
  main: string,
  edits: TextEdit[] = [],
  hooks?: Record<string, string>,
): string {
  const file = source.fileName;
  if (!source.text.includes("import") && !edits.length) return source.text;
  const meta = freshName(source, "__node_meta");
  const initial = edits.length;
  const visit = (node: ts.Node) => {
    if (isImportMeta(node)) edits.push(replacement(node, meta));
    else ts.forEachChild(node, visit);
  };
  visit(source);
  if (!edits.length) return source.text;
  if (edits.length === initial) return applyEdits(source.text, edits);
  const values = file.startsWith("data:")
    ? { url: file, main: false }
    : { url: pathToFileURL(file).href, dirname: dirname(file), filename: file, main: file === main };
  const body = applyEdits(source.text, edits).replace(/^#!.*/, "");
  const init = `const ${meta} = { __proto__: null, ...${JSON.stringify(values)} };\n`;
  if (!hooks) return init + body;
  const helper = freshName(source, "__node_meta_resolve");
  hooks[helper] = START;
  return `import { resolveFor as ${helper} } from "${helper}";\n${init}${meta}.resolve = ${helper}(${meta}.url);\n${body}`;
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
function builtinNames(library: NodeLibrary, id: string, requests: readonly ModuleStatement[], namespace: boolean) {
  const names = providedMembers(library, id)!;
  if (namespace || requests.some(takesNamespace)) return names;
  const wanted = new Set(requests.flatMap((request) => namedElements(request).map(elementMember)));
  return names.filter((name) => wanted.has(name));
}

export type DynamicTarget = LocalTarget | RequireTarget;
export type DynamicLinks = Map<ts.CallExpression, Map<string, DynamicTarget>>;

function importCase(name: string, operation: string, prepare: string) {
  const match = `if (name === ${JSON.stringify(name)})`;
  return prepare ? `${match} { ${prepare} return ${operation}; }` : `${match} return ${operation};`;
}

function importFunction(fn: string, cases: string[], exported: boolean, options: string, parent?: string) {
  const dispatch = [...cases, "return runtime.missing(name);"].join("\n    ");
  // Conversion precedes Node's import hook. Loader errors reject its promise.
  const body = parent
    ? `return importChannel.tracePromise(() => {
    try { ${dispatch} } catch (error) { return Promise.reject(error); }
  }, { __proto__: null, parentURL: ${JSON.stringify(parent)}, url: name });`
    : dispatch;
  return `${exported ? "export " : ""}function ${fn}(value${options}) {
  try {
    const name = \`\${value}\`;
    ${body}
  } catch (error) { return Promise.reject(error); }
}`;
}

/** Preserve each ES caller's own URL map. CommonJS wrappers and computed
 * dispatch share START, where the runtime records any unexpected choice. */
function importSites(
  sites: DynamicLinks,
  graph: RequireGraph,
  modules: ReadonlyMap<string, string>,
  keyOf: (target: RequireTarget, type: string) => string,
  resolutions: ProjectModuleResolutions,
  trace: boolean,
  hooked?: Imports,
) {
  const links = resolutions[START]!;
  type Caller = { source: ts.SourceFile; changes: TextEdit[]; helpers: string[] };
  const callers = new Map<string, Caller>();
  const functions: string[] = [];
  let rejects = false;
  let dataErrors = false;
  for (const [call, targets] of sites) {
    const source = call.getSourceFile();
    const fileName = source.fileName;
    const site: Caller = callers.get(fileName) ?? { source, changes: [], helpers: [] };
    callers.set(fileName, site);
    const { changes, helpers } = site;
    const caller = modules.get(fileName);
    const local = caller ? resolutions[caller] : undefined;
    const argument = call.arguments[0]!;
    // Even a literal import needs the original caller's base outside the module.
    const literal = !trace && !hooked && ts.isStringLiteralLike(argument) && !graph.get(fileName)?.separateBody;
    const cases: string[] = [];
    const options = call.arguments.length === 2 ? ", options" : "";
    for (const [name, target] of targets) {
      const guard = hooked ? "loader.rejectUnsupported(name);" : "";
      if ("code" in target) {
        rejects = true;
        dataErrors ||= /^data:/i.test(name);
        cases.push(importCase(name, `rejectImport(${rejectionArguments(target)}${options})`, guard));
        continue;
      }
      const type = hooked ? requestedType(argument) : "javascript";
      const key = keyOf(target, type);
      if (literal && local) {
        local[name] = key;
        continue;
      }
      links[key] = key;
      const request = JSON.stringify(key);
      if (literal) changes.push(replacement(argument, request));
      else {
        const prepare =
          hooked && "file" in target && type !== "other"
            ? `loader.prepare(${hookPlan(hooked, fileName, name, target.file, type)});`
            : guard;
        cases.push(importCase(name, `import(${request}${options})`, prepare));
      }
    }
    if (!cases.length) continue;
    // Replace just the keyword. Evaluation stays at the call site and ToString failures reject.
    const fn = freshName(source, "__node_import_" + functions.length);
    changes.push(replacement(call.expression, fn));
    if (local) {
      // The helper lives outside the application scope. A real ./start.js
      // or a local binding named runtime must still mean what the author wrote.
      local[fn] = START;
      changes.push({ start: source.text.length, end: source.text.length, text: `\nimport { ${fn} } from "${fn}";\n` });
    } else helpers.push(fn);
    const parent = fileName.startsWith("data:") ? fileName : pathToFileURL(fileName).href;
    functions.push(importFunction(fn, cases, !!local, options, trace ? parent : undefined));
  }
  const wrappers = new Map<string, string>();
  for (const [file, { source, changes, helpers }] of callers)
    if (!modules.has(file))
      wrappers.set(file, fileWrapper(applyEdits(source.text, changes), !!graph.get(file)?.separateBody, helpers));
  if (rejects) functions.push(importFailureSource(dataErrors));
  return { callers, wrappers, helpers: functions.join("\n") };
}

/** Defer the loader so the first require runs the real module synchronously.
 * The loader returns the same live namespace that an import sees. */
function requireSites(
  library: NodeLibrary,
  imports: Imports,
  modules: ReadonlyMap<string, string>,
  wrappers: Map<string, string>,
) {
  const loaders: Record<string, string> = {};
  const requires: string[] = [];
  const awaits = new Map<string, boolean>();
  const asynchronous = (file: string) => {
    if (!awaits.has(file)) awaits.set(file, suspendsAtAwait(imports.get(file)!.source));
    return awaits.get(file);
  };
  let rejectAsync = "";
  for (const [file, { required, source }] of imports) {
    if (!required) continue;
    // Even import defer would start async dependencies at startup.
    // Reject the whole static graph before it can have any side effects.
    if ([...staticClosure(imports, file)].some(asynchronous)) {
      rejectAsync ||= `const __node_async_error = ${asyncModuleError(library)};\n`;
      wrappers.set(
        file,
        `function(exports, require, module) {
        throw __node_async_error(module.filename, module.parent, undefined);
      }`,
      );
      continue;
    }
    const key = modules.get(file)!;
    const names = new Set(source.statements.flatMap((statement) => [...directExportNames(statement)]));
    const loader = key + ".require.js";
    const interop = names.has("default") && !names.has("__esModule") && !names.has("module.exports");
    if (interop) loaders[key + ".interop.js"] = esModuleInterop(key);
    loaders[loader] = esModuleLoader(interop ? key + ".interop.js" : key, names.has("module.exports"));
    const binding = "__node_require_" + requires.length;
    requires.push(`import defer * as ${binding} from ${JSON.stringify(loader)};\n`);
    wrappers.set(file, `function(exports, require, module) { module.exports = ${binding}.__cjs_load(); }`);
  }
  return { loaders, requires: requires.join("") + rejectAsync };
}

export function modulesOnNodeLibrary(
  library: NodeLibrary,
  graph: RequireGraph,
  main: string,
  parts: NodeParts,
  given: GivenFiles,
  imports: Imports,
  dynamic: DynamicLinks = new Map(),
  hooks?: ReadonlySet<ModuleStatement>,
) {
  const modules = new Map([...imports.keys()].map((file, i) => [file, `./es${i}.mjs`]));
  // Static and dynamic requests share a facade. Only declarations can
  // make a CommonJS record part of the eager module graph.
  const facades = new Map<string, { key: string; builtin: boolean; namespace: boolean; requests: ModuleStatement[] }>();
  function facade(id: string, builtin: boolean, declaration?: ModuleStatement) {
    let entry = facades.get(id);
    if (!entry) {
      entry = { key: `./imports${facades.size}.js`, builtin, namespace: false, requests: [] };
      facades.set(id, entry);
    }
    if (declaration) entry.requests.push(declaration);
    else entry.namespace = true;
    return entry.key;
  }
  // The CommonJS JSON factory runs only when the typed namespace evaluates.
  const json = new Map<string, string>();
  function keyOf(file: string, declaration?: ModuleStatement) {
    const module = modules.get(file);
    if (module) return module;
    if (!file.endsWith(".json") && !file.startsWith("data:")) return facade(file, false, declaration);
    if (!json.has(file)) json.set(file, typedModuleName(`./data${json.size}${hooks ? ".mjs" : ""}`, "json"));
    return json.get(file)!;
  }
  const texts = new Map<string, string>();
  function dynamicKey(target: RequireTarget, type: string) {
    if ("builtin" in target) return facade(target.builtin, true);
    const { file } = target;
    if (!hooks || !textCandidate(file)) return keyOf(file);
    if (!texts.has(file)) texts.set(file, `./text${texts.size}.mjs`);
    const key = texts.get(file)!;
    return type === "text" ? typedModuleName(key, "text") : key;
  }
  const projectResolutions: ProjectModuleResolutions = { [START]: Object.create(null) };
  for (const key of modules.values()) projectResolutions[key] = Object.create(null);
  const trace = dynamic.size > 0 && parts.builtins.includes("diagnostics_channel");
  const { callers, wrappers, helpers } = importSites(
    dynamic,
    graph,
    modules,
    dynamicKey,
    projectResolutions,
    trace,
    hooks ? imports : undefined,
  );
  const { loaders, requires } = requireSites(library, imports, modules, wrappers);
  const start = programOnNodeLibrary(graph, main, parts, given, { keys: modules, wrappers });
  const entry = modules.has(main) ? `import "${modules.get(main)}";\n` : "";
  const files: Record<string, string> = {
    ...loaders,
    [START]: `${requires}${helpers}\nexport const runtime = ${start}`,
    [ENTRY]: `${NODE}${entry}runtime.finish();`,
  };
  if (trace)
    files[START] += '\nconst importChannel = runtime.builtin("diagnostics_channel").tracingChannel("module.import");\n';
  if (hooks) files[START] += hookStartup(library, parts.startup);
  for (const [file, { source, requests }] of imports) {
    const key = modules.get(file)!;
    const links = projectResolutions[key]!;
    const changes = callers.get(file)?.changes ?? [];
    for (const { declaration, target } of requests) {
      if ("file" in target && hooks?.has(declaration)) {
        // TypeScript resolves each spelling only once per file. Give the
        // JavaScript request its own link, keeping the original name for hooks.
        const js = moduleFile(keyOf(target.file));
        const alias = freshName(source, "__node_js_" + declaration.pos);
        changes.push(replacement(declaration.moduleSpecifier!, JSON.stringify(alias)));
        links[alias] = js;
        files[js] ??= readFileSync(target.file, "utf8") + "\nexport {};";
        continue;
      }
      links[specifierOf(declaration)] =
        "file" in target ? keyOf(target.file, declaration) : facade(target.builtin, true, declaration);
    }
    files[key] = moduleSource(source, main, changes, hooks ? links : undefined);
  }
  for (const [file, key] of texts) {
    const source = typedModuleSource(file, readFileSync(file, "utf8"), "text");
    files[key] = source;
    files[typedModuleName(key, "text")] = source;
  }
  for (const [file, key] of json) {
    if (!file.startsWith("data:")) {
      files[key] = NODE + `export default runtime.commonJS(${JSON.stringify(file)});`;
      continue;
    }
    const data = dataModule(new URL(file));
    if (data?.format !== "json") throw Error("Expected an embedded JSON module");
    const { helpers, value } = jsonInitializer(data.text);
    files[key] = helpers + `export default ${value};`;
  }
  // Only the static closure reserves CommonJS records before entry. Lazy imports
  // must not populate require.cache until the guest actually imports them.
  const eager = staticClosure(imports, main);
  const linked = new Set<string>();
  for (const [id, { key, builtin, namespace, requests }] of facades) {
    const registry = builtin && id === "module";
    if (registry && !namespace && requests.every(importsCreator)) {
      files[key] = NODE + "export const createRequire = runtime.createRequire;";
    } else {
      const seen = new Set<string>();
      const names = new Set(builtin ? builtinNames(library, id, requests, namespace) : commonNames(graph, id, seen));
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
