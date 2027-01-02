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
// `resolve/cjs-loader-graph.ts`. The module's first directive says where the file's code is sloppy.

import { DEFAULT_EXPORT } from "./cjs-rewrite.js";
import {
  type RequireCall,
  type UnsupportedUse,
  type WrapperNames,
  wrapperNames,
  isEqualityTest,
  memberName,
  MODULE_MEMBERS,
} from "./cjs-wrapper-names.js";
import {
  isDeleteOperand,
  isJsPropertyDeclarationTarget,
  isStoredInto,
  isStoreTarget,
  outermostParenthesized,
} from "./shared/binding-writes.js";
import { forEachOwnScopeUse } from "./shared/body-references-own-this.js";
import { COMMONJS_BODY, LOADER_EXPORT, SLOPPY_DIRECTIVE } from "./shared/contracts/cjs-loader-abi.js";
import { unsupportedCall } from "./shared/contracts/unsupported-call.js";
import { hasUseStrictPrologue } from "./shared/is-strict-function.js";
import { jsonInitializer } from "./shared/json-initializer.js";
import { COMPUTED_NAME, COMPUTED_RESOLVE, lookupFunction, RUN_TIME_LOOKUPS } from "./shared/cjs-run-time-files.js";
import { ts } from "./ts-api.js";

interface TextEdit {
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
  /** What the file requires and the graph has: a specifier to the one under which the file imports its loader. */
  readonly linked: ReadonlyMap<string, string>;
  /** For a specifier that the program computes: the text that it has then, undefined where it can't have it. */
  readonly computed?: ReadonlyMap<string, string | undefined>;
  /** What `require.main` is. Undefined where nothing runs a CommonJS file as the main one. */
  readonly main?: MainModule;
  /** What `module.parent` is: null in the main file, else the module of one that requires this. Undefined: not known. */
  readonly parent?: "module" | null;
  /** This file starts in an unmodified realm before any other user module can run. */
  readonly freshModule?: boolean;
  /** Called where the file looks for a name that it computes. Undefined for a program without files when it runs. */
  readonly findsFiles?: () => void;
  /** Guest filenames in a WASI command or a project with an instance-local filesystem. */
  readonly paths?: {
    readonly filename: string;
    readonly resolve: (relative: string) => string | undefined;
    /** Hears of each use of `__dirname`. */
    readonly readsFolder?: (dirname: ts.Node) => void;
  };
}

/** `base`, or a longer name that the file's text does not have. */
export function freshName(source: ts.SourceFile, base: string): string {
  let name = base;
  while (source.text.includes(name)) name += "_";
  return name;
}

/** What an ES module imports of `node:module` to make its own `require`. */
export const CREATE_REQUIRE = "createRequire";

/**
 * Functions that end the program, by what they stand for: a caught error would let the program go on with an answer
 * Node does not give. No path lowers an `unsupportedCall`, so its function is one that aborts and that a build names
 * (`ir/control-flow/abort-bodies.ts`). The caller, not the message, says which file it was.
 */
export class Aborts {
  readonly functions = new Map<string, string>();

  /** `links`: where the program may have files when it runs, whether it has, and the name of this one. */
  constructor(
    private readonly source: ts.SourceFile,
    private readonly links: Pick<CommonJsLinks, "findsFiles" | "paths"> = {},
  ) {}

  /** The name of the function for `what`. */
  name(what: string): string {
    if (what === CREATE_REQUIRE) return this.createRequire();
    const name = freshName(this.source, `__cjs_unsupported_${what.replace(/\W+/g, "_")}`);
    const abort = `return ${unsupportedCall(what)};`;
    const lookup = this.links.findsFiles ? RUN_TIME_LOOKUPS.get(what) : undefined;
    if (lookup !== undefined) this.links.findsFiles!();
    this.functions.set(
      name,
      lookup === undefined
        ? `function ${name}() {\n  ${abort}\n}\n`
        : lookupFunction(name, lookup, this.links.paths?.filename, abort),
    );
    return name;
  }

  /** It makes a `require` that ends the program when it is called: many a program makes one that it never needs. */
  private createRequire(): string {
    const name = freshName(this.source, "__cjs_create_require");
    const members = `  require.resolve = ${this.name("require.resolve")};\n`;
    const abort = `return ${unsupportedCall(CREATE_REQUIRE)};`;
    this.functions.set(
      name,
      `function ${name}() {\n  const require = () => { ${abort} };\n${members}  return require;\n}\n`,
    );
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

/** What a file does with its `require`. */
export type RequireUses = Pick<WrapperNames, "requires" | "passesRequire" | "passedSpecifiers">;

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
  aborts: Aborts,
  closedModuleAlias = false,
): string {
  if (!uses.passesRequire) return `function ${name}(id) {\n  ${MISSING_MODULE}}\n`;
  const isOneOf = (specifiers: readonly string[]) =>
    specifiers.map((specifier) => `id === ${JSON.stringify(specifier)}`).join(" || ");
  const loads = [...loaders].map(([specifier, loader]) => `  if (${isOneOf([specifier])}) return ${loader}();\n`);
  if (closedModuleAlias) return `function ${name}(id) {\n${loads.join("")}  ${MISSING_MODULE}}\n`;
  const missing = [...requiredSpecifiers(uses)].filter((specifier) => !loaders.has(specifier));
  const isUnseen = missing.length > 0 ? `if (!(${isOneOf(missing)})) ` : "";
  const unseen = `  ${isUnseen}return ${aborts.name(COMPUTED_NAME)}(id);\n`;
  return `function ${name}(id) {\n${loads.join("")}${unseen}${missing.length > 0 ? `  ${MISSING_MODULE}` : ""}}\n`;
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

/** The module's own `this`, which is its first `exports` object. */
function ownThisEdits(source: ts.SourceFile, name: string): TextEdit[] {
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
function requireEdit(call: ts.CallExpression, loader: string): TextEdit {
  return call.arguments.length === 1 ? replacement(call, `${loader}()`) : replacement(call.expression, loader);
}

/**
 * The calls of `requires` linked to the loaders of their modules, one with no module to the function `require`.
 * `linked`: as in {@link CommonJsLinks}.
 */
export function linkRequireCalls(
  source: ts.SourceFile,
  requires: readonly RequireCall[],
  linked: ReadonlyMap<string, string>,
  require: string,
) {
  const dependency = freshName(source, "__cjs_dep");
  const loaders = new Map([...linked.keys()].map((specifier, index) => [specifier, `${dependency}${index}`]));
  const imports = [...linked].map(
    ([specifier, from]) => `import { ${LOADER_EXPORT} as ${loaders.get(specifier)!} } from ${JSON.stringify(from)};\n`,
  );
  const edits = requires.map(({ specifier, call }) =>
    loaders.has(specifier) ? requireEdit(call, loaders.get(specifier)!) : replacement(call.expression, require),
  );
  return { loaders, imports, edits };
}

/**
 * The global `process`, for a file that reads it. No target has the global: it is the default export of Node's module,
 * as there (`node-library/shipped-modules.ts`).
 */
export const PROCESS_IMPORT = `import process from "node:process";\n`;

/** These uses were already checked against lexical bindings by wrapperNames.
 * Only replace a whole resolve call when the sole argument cannot have effects. */
function pathRead(
  { what, node, isCallee }: UnsupportedUse,
  paths: CommonJsLinks["paths"],
  stableResolver: boolean,
): TextEdit | undefined {
  if (!paths) return;
  if (what === "__filename" || what === "__dirname") {
    // Deleting a binding and deleting the value of a string literal give different results.
    if (isDeleteOperand(node)) return;
    if (what === "__dirname") paths.readsFolder?.(node);
    const value =
      what === "__filename" ? paths.filename : paths.filename.slice(0, paths.filename.lastIndexOf("/")) || "/";
    const text = JSON.stringify(value);
    return replacement(node, ts.isShorthandPropertyAssignment(node.parent) ? what + ": " + text : text);
  }
  if (
    what !== "require.resolve" ||
    !stableResolver ||
    !isCallee ||
    !ts.isPropertyAccessExpression(node) ||
    ts.isOptionalChain(node)
  )
    return;
  const call = node.parent;
  if (!ts.isCallExpression(call) || ts.isOptionalChain(call) || call.arguments.length !== 1) return;
  const arg = call.arguments[0]!;
  if (!ts.isStringLiteral(arg) || arg.text.startsWith("/") || arg.text.includes("\\")) return;
  const path = paths.resolve(arg.text);
  return path === undefined ? undefined : replacement(call, JSON.stringify(path));
}

/** Whether `use` is `require.resolve(name)`. What a literal name is, the compiler knows: it is no name of a file here. */
function resolvesComputedName({ what, node, isCallee }: UnsupportedUse): boolean {
  if (what !== "require.resolve" || !isCallee) return false;
  const { arguments: values } = node.parent as ts.CallExpression;
  return values.length === 1 && !ts.isStringLiteralLike(values[0]!) && !ts.isSpreadElement(values[0]!);
}

export function wrapperEdits(
  names: Pick<WrapperNames, "holdsRequire" | "unsupported">,
  paths: CommonJsLinks["paths"],
  aborts?: Aborts,
): TextEdit[] {
  // A non-call use may replace or delete the wrapper's resolve property.
  const stableResolver =
    !names.holdsRequire && !names.unsupported.some(({ what, isCallee }) => what === "require.resolve" && !isCallee);
  const edits: TextEdit[] = [];
  for (const use of names.unsupported) {
    const isLookup = stableResolver && resolvesComputedName(use);
    const edit =
      pathRead(use, paths, stableResolver) ?? aborts?.edit(isLookup ? { ...use, what: COMPUTED_RESOLVE } : use);
    if (edit) edits.push(edit);
  }
  return edits;
}

const isNullish = (node: ts.Node): boolean =>
  node.kind === ts.SyntaxKind.NullKeyword ||
  (ts.isIdentifier(node) && node.text === "undefined") ||
  ts.isVoidExpression(node);

/** Whether `use` asks which module `module.parent` is. The one that {@link parentModule} makes can't answer. */
function asksWhichParent({ node }: UnsupportedUse): boolean {
  // `node` is `module`.
  const parent = outermostParenthesized(node.parent as ts.Expression).parent;
  if (!ts.isBinaryExpression(parent)) return false;
  if (parent.operatorToken.kind === ts.SyntaxKind.InstanceOfKeyword) return true;
  return isEqualityTest(parent) && !isNullish(parent.left) && !isNullish(parent.right);
}

/**
 * `module.parent` where it is a module: with a list for modules that the program makes itself. The graph's are not in it,
 * and no other member is known.
 */
function parentModule(aborts: Aborts): string {
  const unknown = aborts.call("other members of module.parent than children");
  const members = [...MODULE_MEMBERS, "exports", "require"].filter((member) => member !== "children");
  const getters = members.map((member) => `get ${member}() { return ${unknown}; }`);
  return `{ children: [], ${getters.join(", ")} }`;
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

/** The text of a CommonJS entry that stays an ES module, with its reads of `require.main` and `module.parent` answered. */
export function withMainAnswered(source: ts.SourceFile, main: MainModule | undefined): string {
  const names = /\brequire\b|\bparent\b/.test(source.text) ? wrapperNames(source) : undefined;
  if (!names) return source.text;
  const aborts = new Aborts(source);
  const edits = mainEdits(names, main, aborts);
  for (const { node, isCallee, what } of main ? names.unsupported : []) {
    const read = node.parent as ts.Expression;
    if (what === "module.parent" && !isCallee && !isStoreTarget(read)) edits.push(replacement(read, "null"));
  }
  if (edits.length === 0) return source.text;
  const text = applyEdits(source.text, edits);
  return [text, ...aborts.functions.values()].join("\n");
}

/** What a module that is made of this CommonJS file begins with: a module's code is strict, and the file's may not be. */
export const strictnessOf = (source: ts.SourceFile): string =>
  hasUseStrictPrologue(source.statements) ? "" : SLOPPY_DIRECTIVE;

/** A CommonJS file's text with its `require` calls linked, and what that text needs around it. */
function linkSource(source: ts.SourceFile, links: CommonJsLinks) {
  const { linked, computed, main, parent, freshModule, paths } = links;
  const names = wrapperNames(source);
  const aborts = new Aborts(source, links);
  const calls = linkRequireCalls(source, names.requires, linked, "require");
  const { loaders, imports } = calls;
  const thisName = freshName(source, "__cjs_this");
  const thisEdits = ownThisEdits(source, thisName);
  const isAnswered = (use: UnsupportedUse): boolean =>
    parent !== undefined && use.what === "module.parent" && (parent === null || !asksWhichParent(use));
  const unsupported = names.unsupported.filter((use) => !isAnswered(use));
  const edits = [
    ...thisEdits,
    ...calls.edits,
    ...wrapperEdits({ holdsRequire: names.holdsRequire, unsupported }, paths, aborts),
    ...mainEdits(names, main, aborts),
  ];
  const leavesRequire = names.keepsRequire || !names.requires.every(({ specifier }) => loaders.has(specifier));
  const closed = names.moduleAlias === "closed" || (freshModule === true && names.moduleAlias === "fresh");
  const byName = new Map(
    [...loaders].flatMap(([specifier, loader]) => {
      const name = computed?.has(specifier) ? computed.get(specifier) : specifier;
      return name === undefined ? [] : [[name, loader] as const];
    }),
  );
  const requireText = leavesRequire ? requireFunction("require", names, byName, aborts, closed) : "";
  if (names.readsProcess) imports.push(PROCESS_IMPORT);
  const members = ["exports: {}"];
  if (names.readsModuleRequire) members.push("require: require");
  if (names.unsupported.some(isAnswered)) members.push(`parent: ${parent === null ? "null" : parentModule(aborts)}`);
  return {
    prelude: strictnessOf(source) + imports.join("") + [...aborts.functions.values()].join("") + requireText,
    text: applyEdits(source.text, edits),
    /** The name of the module's own `this`, where it is used. */
    thisName: thisEdits.length > 0 ? thisName : undefined,
    /** The members of the file's `module` object. */
    module: `{ ${members.join(", ")} }`,
    /** A `var require` of the file is the wrapper's parameter. */
    bindsRequire: names.replaced.has("require") && names.keepsRequire,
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
  const { prelude, text, thisName, module, bindsRequire } = linkSource(source, links);
  const link =
    cycleSpecifier === undefined
      ? ""
      : `import { __cjs_link } from ${JSON.stringify(cycleSpecifier)};\n__cjs_link(__cjs_load);\n`;
  return `${prelude}${link}var __cjs_module = null;
function ${COMMONJS_BODY}(module, exports${bindsRequire ? ", require" : ""}${thisName ? `, ${thisName}` : ""}) {
${text}
}
export function __cjs_load() {
  if (__cjs_module === null) {
    __cjs_module = ${module};
    try {
      ${COMMONJS_BODY}(__cjs_module, __cjs_module.exports${bindsRequire ? ", require" : ""}${thisName ? ", __cjs_module.exports" : ""});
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
export const cycleLoader = `var __cjs_linked = null;
export function __cjs_link(load) {
  __cjs_linked = load;
}
export function __cjs_load() {
  return __cjs_linked();
}
`;

/**
 * The loader of a JSON file. One that is not valid throws when it is loaded, as in Node. The variable has no type, so a
 * TypeScript importer can read any member.
 */
export function jsonLoader(json: string): string {
  const { helpers, value } = jsonInitializer(json.replace(/^\uFEFF/, ""));
  return `${helpers}let __cjs_value;
export function __cjs_load() {
  return (__cjs_value ??= ${value});
}
`;
}

/**
 * What an ES module imports of a CommonJS file: `module.exports` as the default, and the names Node finds in it. As in
 * Node, each is read once, when the file has run, and is undefined if it is no own property or its getter throws.
 * `members`: names that code compiled to CommonJS reads of `module.exports`, inherited ones too.
 */
export function commonJsFacade(
  loaderSpecifier: string,
  names: ReadonlySet<string>,
  members: ReadonlySet<string>,
  nodeMarker = false,
): string {
  const reads: string[] = [];
  const exported = ["__cjs_exports as default"];
  // Node 23+ also names the snapshot itself, even if the object has an own property by this name.
  if (nodeMarker) exported.push('__cjs_exports as "module.exports"');
  for (const name of new Set([...names, ...members])) {
    if (name === "default" || (nodeMarker && name === "module.exports")) continue;
    const isIdentifier = /^[A-Za-z_$][\w$]*$/.test(name);
    const quoted = JSON.stringify(name);
    const variable = `__cjs_export${reads.length}`;
    exported.push(`${variable} as ${isIdentifier ? name : quoted}`);
    reads.push(`let ${variable};
if (${names.has(name) ? `Object.hasOwn(__cjs_exports, ${quoted})` : "__cjs_exports != null"}) {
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

/** What `require` gives of an ES module, as `__cjs_exports`: its namespace, or the export `whole` that stands for it. */
function importOfRequired(moduleSpecifier: string, whole: string | undefined): string {
  const binding = whole === undefined ? "* as __cjs_exports" : `{ ${JSON.stringify(whole)} as __cjs_exports }`;
  return `import ${binding} from ${JSON.stringify(moduleSpecifier)};\n`;
}

/** A module whose default is what `require` gives of an ES module. */
export const requiredEsModule = (moduleSpecifier: string, whole: string | undefined): string =>
  `${importOfRequired(moduleSpecifier, whole)}export { __cjs_exports as default };\n`;

/** The loader of an ES module. */
export function esModuleLoader(moduleSpecifier: string, whole: string | undefined): string {
  return `${importOfRequired(moduleSpecifier, whole)}export function __cjs_load() {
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
