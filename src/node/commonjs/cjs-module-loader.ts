// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8815) A CommonJS file as an ES module that runs when it is first loaded. The file's text becomes the body of a
// function of `module` and `exports`, as in Node, and `require("x")` becomes a call of the loader of `x`:
//
//     import { __cjs_load as __cjs_dep0 } from "./x";
//     var __cjs_module = null;
//     function ${COMMONJS_BODY}(module, exports) { …const x = __cjs_dep0();… }
//     export function __cjs_load() { … }
//
// So a module runs when Node runs it, a cycle sees the exports so far, and importers get the final `module.exports`.
// A file that ES modules evaluate at the right moment anyway needs no function of its own. The graph is built in
// `resolve/cjs-loader-graph.ts`. The file's code turns strict, as every ES module's is.

import { leadingCode } from "./cjs-leading-code.js";
import { invalidRequire, throwRequestError } from "./cjs-request-error.js";
import type { ModuleCache } from "./cjs-module-cache.js";
import { DEFAULT_EXPORT } from "./cjs-rewrite.js";
import {
  requireCall,
  searchAccess,
  type RequireCall,
  type UnsupportedUse,
  type WrapperNames,
  wrapperNames,
  memberName,
} from "./cjs-wrapper-names.js";
import {
  isDeleteOperand,
  isJsPropertyDeclarationTarget,
  isStoredInto,
  isStoreTarget,
} from "../../shared/binding-writes.js";
import { forEachOwnScopeUse } from "../../shared/body-references-own-this.js";
import { COMMONJS_BODY, LOADER_EXPORT } from "../contracts/cjs-loader-abi.js";
import { unsupportedCall } from "../../shared/contracts/unsupported-call.js";
import { jsonInitializer } from "../../shared/json-initializer.js";
import { ts } from "../../ts-api.js";

export interface TextEdit {
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

/** The CommonJS file that a program runs as its main one, as one of its files sees it. */
export interface MainModule {
  readonly isThisFile: boolean;
  /** Its guest filename, where the program has guest paths. */
  readonly filename: string | undefined;
}

/** Which modules a CommonJS file's text is linked to. */
export interface CommonJsLinks {
  /** The specifiers the graph has a module for. */
  readonly linked: ReadonlySet<string>;
  /** What `require.main` is. Undefined where nothing runs a CommonJS file as the main one. */
  readonly main?: MainModule;
  readonly cache?: ModuleCache;
  readonly dynamic?: readonly TextEdit[];
  /** This file starts in an unmodified realm before any other user module can run. */
  readonly freshModule?: boolean;
  readonly soleCommand?: boolean;
  /** A Node -e script observes its CommonJS bindings on the global object. */
  readonly evalScript?: ReadonlySet<string>;
  readonly forwarded?: { loads: ReadonlySet<string>; properties: string; stop: string };
  /** Guest filenames in a WASI command or a project with an instance-local filesystem. */
  readonly paths?: {
    readonly filename: string;
    /** null denotes a guest lookup miss. undefined is outside the supported boundary. */
    readonly resolve: (relative: string) => string | null | undefined;
    readonly command: boolean;
    readonly searchEdit?: (access: ts.Node, cache: ModuleCache) => TextEdit | undefined;
  };
}

/** `base`, or a longer name that the file's text does not have. */
export function freshName(source: ts.SourceFile, base: string): string {
  let name = base;
  while (source.text.includes(name)) name += "_";
  return name;
}

/**
 * Functions that end the program, by what they stand for: a caught error would let the program go on with an answer
 * Node does not give. No path lowers an `unsupportedCall`, so its function is one that aborts and that a build names
 * (`ir/control-flow/abort-bodies.ts`). The caller, not the message, says which file it was.
 */
export class Aborts {
  readonly functions = new Map<string, string>();

  constructor(private readonly source: ts.SourceFile) {}

  /** The name of the function for `what`. */
  name(what: string): string {
    const name = freshName(this.source, `__cjs_unsupported_${what.replace(/\W+/g, "_")}`);
    this.functions.set(name, `function ${name}() {\n  return ${unsupportedCall(what)};\n}\n`);
    return name;
  }

  call(what: string): string {
    return `${this.name(what)}()`;
  }

  /** `use` replaced by an abort. */
  edit({ node, isCallee, what }: UnsupportedUse): TextEdit {
    const abort = isCallee ? this.name(what) : this.call(what);
    const { parent } = node;
    if (ts.isShorthandPropertyAssignment(parent)) return replacement(node, `${node.getText()}: ${abort}`);
    const isExportedName = ts.isExportSpecifier(parent) && !parent.propertyName;
    return replacement(node, isExportedName ? `${abort} as ${node.getText()}` : abort);
  }
}

/** Membership in a cached Node module record, shared with the graph's cache admission check. */
export function cachedModuleMember(what: string): boolean {
  return /^module\.(id|filename|path|paths|loaded|parent|children)$/.test(what);
}

/** What a file does with its `require`. */
export type RequireUses = Pick<WrapperNames, "requires" | "passesRequire" | "passedSpecifiers">;

export function linkedUses(names: WrapperNames, globals?: ReadonlySet<string>): RequireUses {
  if (!globals?.size) return names;
  const passedSpecifiers = names.passesRequire ? new Set([...globals, ...names.passedSpecifiers]) : globals;
  return { requires: names.requires, passesRequire: true, passedSpecifiers };
}

/** `require` for a name with no linked module: it fails as Node does where a module is missing. */
const MISSING_MODULE = `const error = new Error("Cannot find module '" + id + "'");
  error.code = "MODULE_NOT_FOUND";
  throw error;
`;

/**
 * The function `require` that is left in the file's text, under the name `name`. One that is passed on can be called
 * with any name: with a linked one it loads the module, with one that has no module it fails, and with a name the graph
 * never saw it aborts.
 */
export function requireFunction(
  name: string,
  uses: RequireUses,
  loaders: ReadonlyMap<string, string>,
  aborts: Pick<Aborts, "call">,
  closedModuleAlias = false,
  cache?: ModuleCache,
): string {
  const missing = [...requiredSpecifiers(uses)].filter((id) => !loaders.has(id));
  const match = (id: string) => `id === ${JSON.stringify(id)}`;
  let body = "";
  if (uses.passesRequire || cache?.trace) {
    const targets = uses.passesRequire ? loaders : requiredSpecifiers(uses);
    for (const [id, loader] of loaders)
      if (targets.has(id)) body += `  if (${match(id)}) return ${loader}(${cache?.owner ?? ""});\n`;
  }
  if (uses.passesRequire && !closedModuleAlias && !cache?.guest) {
    const guard = missing.length ? `if (!(${missing.map(match).join(" || ")})) ` : "return ";
    body += `  ${guard}${aborts.call("require of a computed name")};\n`;
  }
  for (const id of missing) {
    const failure = invalidRequire(id);
    if (failure && failure.code !== "MODULE_NOT_FOUND")
      body += `  if (${match(id)}) { ${throwRequestError(failure)} }\n`;
  }
  if (!uses.passesRequire || closedModuleAlias || missing.length || cache?.guest)
    body += cache ? `  return ${cache.request("id")};\n` : `  ${MISSING_MODULE}`;
  if (cache?.trace) body = `  return ${cache.trace}(id, ${cache.owner}, (id) => {\n${body}  });\n`;
  return `function ${name}(id) {\n${body}}\n`;
}

/** Every specifier the file may require. */
export function requiredSpecifiers({ requires, passesRequire, passedSpecifiers }: RequireUses): ReadonlySet<string> {
  return new Set([...requires.map(({ specifier }) => specifier), ...(passesRequire ? passedSpecifiers : [])]);
}

/** The file's text with the edits. A `#!` line is a comment only at the start of a file, which it no longer is. */
export function applyEdits(text: string, edits: readonly TextEdit[]): string {
  let result = "";
  let position = 0;
  for (const { start, end, text: inserted } of [...edits].sort((a, b) => a.start - b.start)) {
    result += text.slice(position, start) + inserted;
    position = end;
  }
  return (result + text.slice(position)).replace(/^#!/, "//");
}

/** The file's own `this` crosses arrows, but stops at a nested function with its own receiver. */
export function ownThisEdits(source: ts.SourceFile, name: string): TextEdit[] {
  const edits: TextEdit[] = [];
  forEachOwnScopeUse(
    [source],
    (node) => node.kind === ts.SyntaxKind.ThisKeyword,
    (use) => void edits.push(replacement(use, name)),
  );
  return edits;
}

export const replacement = (node: ts.Node, text: string): TextEdit => ({ start: node.getStart(), end: node.end, text });

/** `require("x")` as a call of the loader; further arguments are still evaluated. */
function requireEdit(call: ts.CallExpression, loader: string, owner?: string): TextEdit[] {
  if (call.arguments.length === 1) return [replacement(call, `${loader}(${owner ?? ""})`)];
  const edits = [replacement(call.expression, loader)];
  // The first argument is a proven constant. Leave all further arguments at their original positions.
  if (owner) edits.push(replacement(call.arguments[0]!, owner));
  return edits;
}

/**
 * The calls of `requires` linked to the loaders of their modules, one with no module to the function `require`.
 * `linked`: a specifier to the one under which the file imports its loader.
 */
export function linkRequireCalls(
  source: ts.SourceFile,
  requires: readonly RequireCall[],
  linked: ReadonlyMap<string, string>,
  require: string,
  cache?: ModuleCache,
  direct?: ReadonlySet<ts.CallExpression>,
) {
  const { loaders, imports } = loaderImports(freshName(source, "__cjs_dep"), linked, cache);
  const edits = requires.flatMap(({ specifier, call }) =>
    (!cache?.trace || direct?.has(call)) && loaders.has(specifier)
      ? requireEdit(call, loaders.get(specifier)!, cache?.owner)
      : [replacement(call.expression, require)],
  );
  return { loaders, imports, edits };
}

/** Give each require function its own local names for its loader imports. */
export function loaderImports(dependency: string, linked: ReadonlyMap<string, string>, cache?: ModuleCache) {
  const loaders = new Map([...linked.keys()].map((specifier, index) => [specifier, `${dependency}${index}`]));
  const imports = [...linked].map(([specifier, from]) => {
    const loader = loaders.get(specifier)!;
    return (
      cache?.loaderImport(specifier, loader, from) ??
      `import { ${LOADER_EXPORT} as ${loader} } from ${JSON.stringify(from)};\n`
    );
  });
  if (cache) imports.push(cache.declaration);
  return { loaders, imports };
}

/**
 * The global `process`, for a file that reads it. No target has the global: it is the default export of Node's module,
 * as there (`node/library/shipped-modules.ts`).
 */
export const PROCESS_IMPORT = `import process from "node:process";\n`;

/** These uses were already checked against lexical bindings by wrapperNames.
 * Only replace a whole resolve call when the sole argument cannot have effects. */
function pathRead(
  { what, node, isCallee }: UnsupportedUse,
  paths: CommonJsLinks["paths"],
  stableResolver: boolean,
  cache?: ModuleCache,
): TextEdit | undefined {
  if (!paths) return;
  if (what === "__filename" || what === "__dirname") {
    // Deleting a binding and deleting the value of a string literal give different results.
    if (isDeleteOperand(node)) return;
    const { filename } = paths;
    const slash = filename.lastIndexOf("/");
    const value = what === "__filename" ? filename : slash < 0 ? "." : filename.slice(0, slash) || "/";
    const text = JSON.stringify(value);
    return replacement(node, ts.isShorthandPropertyAssignment(node.parent) ? what + ": " + text : text);
  }
  if (
    what !== "require.resolve" ||
    !stableResolver ||
    !isCallee ||
    !(ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) ||
    ts.isOptionalChain(node)
  )
    return;
  const request = requireCall(node);
  if (!request && cache?.guest && ts.isCallExpression(node.parent) && node.parent.arguments.length === 1)
    return replacement(node, `((id) => ${cache.request("id", true)})`);
  if (
    !request ||
    ts.isOptionalChain(request.call) ||
    request.call.arguments.length !== 1 ||
    request.specifier.includes("\\")
  )
    return;
  // Private filesystem projects only opt into direct, literal relative lookups.
  if (!paths.command && (!ts.isPropertyAccessExpression(node) || !ts.isStringLiteral(request.call.arguments[0]!)))
    return;
  const path = paths.resolve(request.specifier);
  if (path === null)
    return cache ? replacement(request.call, cache.request(JSON.stringify(request.specifier), true)) : undefined;
  if (path === undefined) return;
  const value = JSON.stringify(path);
  return replacement(request.call, cache?.lookup(JSON.stringify(request.specifier), value) ?? value);
}

export function wrapperEdits(
  names: Pick<WrapperNames, "passesRequire" | "unsupported">,
  paths: CommonJsLinks["paths"],
  aborts?: Aborts,
  cache?: ModuleCache,
  liveResolve = false,
): TextEdit[] {
  // A non-call use may replace or delete the wrapper's resolve property.
  const stableResolver =
    (!names.passesRequire || !!cache?.guest) &&
    !names.unsupported.some((use) => use.what === "require.resolve" && !use.isCallee && !searchAccess(use));
  const edits: TextEdit[] = [];
  for (const use of names.unsupported) {
    if (liveResolve && use.what === "require.resolve") continue;
    if (cache && !use.isCallee) {
      if (use.what === "require.cache") {
        const access = use.node.parent as ts.Expression;
        if (!isStoreTarget(access) && !isDeleteOperand(access)) {
          edits.push(replacement(access, cache.name));
          continue;
        }
      }
      if (cachedModuleMember(use.what)) continue;
    }
    const access = stableResolver && cache && searchAccess(use);
    const search = access && cache ? paths?.searchEdit?.(access, cache) : undefined;
    const edit = search ?? pathRead(use, paths, stableResolver, cache) ?? aborts?.edit(use);
    if (edit) edits.push(edit);
  }
  return edits;
}

/** `require.main === module` answered, its filename where it has one; an abort for its other members. */
function mainEdits(
  { mainReads, comparesModule }: WrapperNames,
  main: MainModule | undefined,
  aborts: Aborts,
): TextEdit[] {
  return mainReads.map((read) => {
    const parent = read.parent as ts.Expression;
    const equals = comparesModule(read);
    if (equals !== undefined) return replacement(parent, String(equals === (main?.isThisFile === true)));
    if (!main) return replacement(read, "(void 0)");
    const member = memberName(parent);
    const isChanged = member !== undefined && (isStoreTarget(parent) || isDeleteOperand(parent));
    if (main.filename === undefined || isChanged || (member !== undefined && member !== "filename"))
      return replacement(read, aborts.call("require.main of a CommonJS entry"));
    const filename = JSON.stringify(main.filename);
    return member ? replacement(parent, filename) : replacement(read, `({ filename: ${filename} })`);
  });
}

/** The text of a CommonJS entry that stays an ES module, with its reads of `require.main` answered. */
export function withMainAnswered(source: ts.SourceFile, main: MainModule | undefined): string {
  const names = source.text.includes("require") ? wrapperNames(source) : undefined;
  if (!names?.mainReads.length) return source.text;
  const aborts = new Aborts(source);
  const text = applyEdits(source.text, mainEdits(names, main, aborts));
  return [text, ...aborts.functions.values()].join("\n");
}

/** A CommonJS file's text with its `require` calls linked, and what that text needs around it. */
function linkSource(
  source: ts.SourceFile,
  { linked, main, freshModule, soleCommand, paths, cache, dynamic, evalScript, forwarded }: CommonJsLinks,
) {
  const names = wrapperNames(source);
  const aborts = new Aborts(source);
  // Before any user code can subscribe, keep direct builtin reads visible
  // to library pruning. A later call with the same id still needs tracing.
  const direct = new Set<ts.CallExpression>();
  if (cache?.trace && soleCommand)
    leadingCode(source, (id, call) => {
      if (!id.startsWith("node:") || !linked.has(id)) return false;
      direct.add(call);
      return true;
    });
  const calls = linkRequireCalls(source, names.requires, new Map(linked.entries()), "require", cache, direct);
  const { loaders, imports } = calls;
  const thisName = freshName(source, "__cjs_this");
  const thisEdits = ownThisEdits(source, thisName);
  const edits = [
    ...thisEdits,
    ...(dynamic ?? []),
    ...calls.edits,
    ...wrapperEdits(names, paths, aborts, cache, !!forwarded),
    ...(cache && main ? names.mainReads.map((read) => replacement(read, cache.main)) : mainEdits(names, main, aborts)),
  ];
  const extra =
    forwarded && evalScript ? new Set([...forwarded.loads, ...evalScript]) : (forwarded?.loads ?? evalScript);
  const uses = linkedUses(names, extra);
  const dispatched = direct.size ? { ...uses, requires: uses.requires.filter(({ call }) => !direct.has(call)) } : uses;
  const leavesRequire =
    evalScript ||
    names.keepsRequire ||
    dispatched.requires.some(({ specifier }) => cache?.trace || !loaders.has(specifier));
  const closed =
    (!!evalScript?.size && !names.passesRequire) ||
    names.moduleAlias === "closed" ||
    (freshModule === true && names.moduleAlias === "fresh");
  const unknown = forwarded ? { call: () => `${forwarded.stop}("id", id)` } : aborts;
  const requireText = leavesRequire ? requireFunction("require", dispatched, loaders, unknown, closed, cache) : "";
  if (names.readsProcess) imports.push(PROCESS_IMPORT);
  const globals = evalScript
    ? `globalThis.module=module;
globalThis.exports=exports;
globalThis.require=require;
globalThis.__filename="[eval]";
globalThis.__dirname=".";
`
    : "";
  return {
    prelude: imports.join("") + [...aborts.functions.values()].join("") + (cache ? "" : requireText),
    localRequire: cache ? requireText : "",
    exposeRequire: names.readsModuleRequire,
    text: globals + applyEdits(source.text, edits),
    /** The name of the module's own `this`, where it is used. */
    thisName: thisEdits.length > 0 ? thisName : undefined,
    /** The members of the file's `module` object. */
    module: names.readsModuleRequire ? "{ exports: {}, require: require }" : "{ exports: {} }",
    /** A `var require` of the file is the wrapper's parameter. */
    bindsRequire: cache ? !!requireText : names.replaced.has("require") && names.keepsRequire,
  };
}

/**
 * The ES module for the CommonJS file `source`. It runs the file when it is evaluated itself (`cjs-load-order.ts` says
 * where that is as in Node).
 */
export function evaluatedCommonJs(source: ts.SourceFile, links: CommonJsLinks): string {
  const { prelude, text, thisName, module } = linkSource(source, links);
  return `${prelude}var module = ${module};
var exports = module.exports;
${thisName ? `const ${thisName} = module.exports;\n` : ""}export function __cjs_load() {
  return module.exports;
}
${text}
`;
}

/**
 * As {@link evaluatedCommonJs}, but the file runs when it is first loaded. One that throws runs again at the next
 * `require`, as in Node. With `cycleSpecifier` it gives its loader to the {@link cycleLoader} of that name.
 */
export function loadedCommonJs(
  source: ts.SourceFile,
  links: CommonJsLinks,
  cycleSpecifier: string | undefined,
): string {
  const { prelude, text, thisName, module, bindsRequire, localRequire, exposeRequire } = linkSource(source, links);
  const link =
    cycleSpecifier === undefined
      ? ""
      : `import { __cjs_link } from ${JSON.stringify(cycleSpecifier)};\n__cjs_link(__cjs_load);\n`;
  const body = `function ${COMMONJS_BODY}(module, exports${links.cache ? `, ${links.cache.owner}` : ""}${bindsRequire ? ", require" : ""}${thisName ? `, ${thisName}` : ""}) {
${text}
}
`;
  const evaluate = `${COMMONJS_BODY}(__cjs_module, __cjs_module.exports${links.cache ? ", __cjs_module" : ""}${bindsRequire ? ", require" : ""}${thisName ? ", __cjs_module.exports" : ""});`;
  if (links.cache)
    return (
      prelude +
      link +
      body +
      links.cache.loader((links.forwarded?.properties ?? "") + evaluate, localRequire, exposeRequire)
    );
  return `${prelude}${link}var __cjs_module = null;
${body}export function __cjs_load() {
  if (__cjs_module === null) {
    __cjs_module = ${module};
    try {
      ${evaluate}
    } catch (error) {
      __cjs_module = null;
      throw error;
    }
  }
  return __cjs_module.exports;
}
`;
}

/**
 * Stands for the loader of a file in the files of a `require` cycle, which cannot import it: an import cycle would let
 * a file run before its own variables are there. The file links its loader before any module of the cycle is loaded.
 */
export const cycleLoader = (owner: string) => `var __cjs_linked = null;
export function __cjs_link(load) {
  __cjs_linked = load;
}
export function __cjs_load(${owner}) {
  return __cjs_linked(${owner});
}
`;

/**
 * The loader of a JSON file. One that is not valid throws when it is loaded, as in Node. The variable has no type, so a
 * TypeScript importer can read any member.
 */
export function jsonLoader(json: string, cache?: ModuleCache, filename?: string): string {
  const { helpers, value } = jsonInitializer(json, filename);
  if (cache) return cache.declaration + helpers + cache.loader(`__cjs_module.exports = ${value};`);
  return `${helpers}let __cjs_value;
export function __cjs_load() {
  return (__cjs_value ??= ${value});
}
`;
}

/**
 * What an ES module imports of a CommonJS file: `module.exports` as the default, and the names Node finds in it. As in
 * Node, each is read once, when the file has run, and is undefined if it is no own property or its getter throws.
 */
export function commonJsFacade(loaderSpecifier: string, names: Iterable<string>, nodeMarker = false): string {
  const reads: string[] = [];
  const exported = ["__cjs_exports as default"];
  // Node 23+ also names the snapshot itself, even if the object has an own property by this name.
  if (nodeMarker) exported.push('__cjs_exports as "module.exports"');
  for (const name of names) {
    if (name === "default" || (nodeMarker && name === "module.exports")) continue;
    const isIdentifier = /^[A-Za-z_$][\w$]*$/.test(name);
    const quoted = JSON.stringify(name);
    const variable = `__cjs_export${reads.length}`;
    exported.push(`${variable} as ${isIdentifier ? name : quoted}`);
    reads.push(`let ${variable};
if (Object.hasOwn(__cjs_exports, ${quoted})) {
  try {
    ${variable} = __cjs_exports${isIdentifier ? `.${name}` : `[${quoted}]`};
  } catch {}
}
`);
  }
  return `import { __cjs_load } from ${JSON.stringify(loaderSpecifier)};
const __cjs_exports = __cjs_load();
${reads.join("")}export { ${exported.join(", ")} };
`;
}

/** The namespace `require` gives of an ES module with a default export: transpiled importers look for `__esModule`. */
export function esModuleInterop(moduleSpecifier: string): string {
  const from = JSON.stringify(moduleSpecifier);
  return `export * from ${from};\nexport { default } from ${from};\nexport const __esModule = true;\n`;
}

/** The loader of an ES module: `require` gives its namespace, or the export it names `module.exports`. */
export function esModuleLoader(moduleSpecifier: string, namesModuleExports: boolean): string {
  const binding = namesModuleExports ? `{ "module.exports" as __cjs_exports }` : "* as __cjs_exports";
  return `import ${binding} from ${JSON.stringify(moduleSpecifier)};
export function __cjs_load() {
  return __cjs_exports;
}
`;
}

/** The names that only a file has at its top which js2 made of a CommonJS module. */
const COMMONJS_MARKS = [DEFAULT_EXPORT, LOADER_EXPORT];

/**
 * (#9710) Whether `name` is the `module` or `exports` that js2 gives a CommonJS module, in a file that puts nothing else
 * in it: an object in every run.
 */
export function isModuleObject(name: ts.Identifier, checker: ts.TypeChecker): boolean {
  if (name.text !== "module" && name.text !== "exports") return false;
  const declarations = checker
    .getSymbolAtLocation(name)
    ?.declarations?.filter((of) => !isJsPropertyDeclarationTarget(of));
  const [declaration, second] = declarations ?? [];
  const file = name.getSourceFile();
  if (!declaration || second || isStoredInto(file, name.text, ts.getNameOfDeclaration(declaration))) return false;
  const owner = declaration.parent;
  if (ts.isFunctionDeclaration(owner)) return owner.name?.text === COMMONJS_BODY;
  return (
    owner.parent.parent === file &&
    COMMONJS_MARKS.some((mark) => checker.resolveName(mark, file, ts.SymbolFlags.Value, false))
  );
}
