// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8815) A CommonJS file as an ES module that runs when it is first loaded. The file's text becomes the body of a
// function of `module` and `exports`, as in Node, and `require("x")` becomes a call of the loader of `x`:
//
//     import { __cjs_load as __cjs_dep0 } from "./x";
//     var __cjs_module = null;
//     function __cjs_body(module, exports) { …const x = __cjs_dep0();… }
//     export function __cjs_load() { … }
//
// So a module runs when Node runs it, a cycle sees the exports so far, and importers get the final `module.exports`.
// A file that ES modules evaluate at the right moment anyway needs no function of its own. The graph is built in
// `resolve/cjs-loader-graph.ts`. The file's code turns strict, as every ES module's is.

import { DEFAULT_EXPORT } from "./cjs-rewrite.js";
import { COMMONJS_BODY } from "./ir/text/source-units.js";
import { type RequireCall, type UnsupportedUse, type WrapperNames, wrapperNames } from "./cjs-wrapper-names.js";
import { forEachOwnScopeUse } from "./shared/body-references-own-this.js";
import { LOADER_EXPORT } from "./shared/contracts/cjs-loader-abi.js";
import { unsupportedCall } from "./shared/contracts/unsupported-call.js";
import { ts } from "./ts-api.js";

interface TextEdit {
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

/** Which modules a CommonJS file's text is linked to. */
export interface CommonJsLinks {
  /** The specifiers the graph has a module for. */
  readonly linked: ReadonlySet<string>;
  /** Whether `require.main` is undefined, as in a program whose entry is an ES module. */
  readonly entryIsEsModule: boolean;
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
    return replacement(node, ts.isShorthandPropertyAssignment(node.parent) ? `${node.getText()}: ${abort}` : abort);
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
): string {
  if (!uses.passesRequire) return `function ${name}(id) {\n  ${MISSING_MODULE}}\n`;
  const isOneOf = (specifiers: readonly string[]) =>
    specifiers.map((specifier) => `id === ${JSON.stringify(specifier)}`).join(" || ");
  const loads = [...loaders].map(([specifier, loader]) => `  if (${isOneOf([specifier])}) return ${loader}();\n`);
  const missing = [...requiredSpecifiers(uses)].filter((specifier) => !loaders.has(specifier));
  const unseen = `  ${missing.length > 0 ? `if (!(${isOneOf(missing)})) ` : "return "}${aborts.call("require of a computed name")};\n`;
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
 * `linked`: a specifier to the one under which the file imports its loader.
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

/** A CommonJS file's text with its `require` calls linked, and what that text needs around it. */
function linkSource(source: ts.SourceFile, { linked, entryIsEsModule }: CommonJsLinks) {
  const names = wrapperNames(source);
  const aborts = new Aborts(source);
  const calls = linkRequireCalls(source, names.requires, new Map(linked.entries()), "require");
  const { loaders, imports } = calls;
  const thisName = freshName(source, "__cjs_this");
  const thisEdits = ownThisEdits(source, thisName);
  const edits = [
    ...thisEdits,
    ...calls.edits,
    ...names.unsupported.map((use) => aborts.edit(use)),
    ...names.mainReads.map((read) =>
      replacement(read, entryIsEsModule ? "(void 0)" : aborts.call("require.main of a CommonJS entry")),
    ),
  ];
  const leavesRequire = names.keepsRequire || !names.requires.every(({ specifier }) => loaders.has(specifier));
  const requireText = leavesRequire ? requireFunction("require", names, loaders, aborts) : "";
  // No target has the global: it is the default export of Node's module, as there (`node-library/shipped-modules.ts`).
  if (names.readsProcess) imports.push(`import process from "node:process";\n`);
  return {
    prelude: imports.join("") + [...aborts.functions.values()].join("") + requireText,
    text: applyEdits(source.text, edits),
    /** The name of the module's own `this`, where it is used. */
    thisName: thisEdits.length > 0 ? thisName : undefined,
    /** The members of the file's `module` object. */
    module: names.readsModuleRequire ? "{ exports: {}, require: require }" : "{ exports: {} }",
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
function __cjs_body(module, exports${bindsRequire ? ", require" : ""}${thisName ? `, ${thisName}` : ""}) {
${text}
}
export function __cjs_load() {
  if (__cjs_module === null) {
    __cjs_module = ${module};
    try {
      __cjs_body(__cjs_module, __cjs_module.exports${bindsRequire ? ", require" : ""}${thisName ? ", __cjs_module.exports" : ""});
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

/** Whether JSON text is valid and means the same as a literal, which takes a key `__proto__` for the prototype. */
function isLiteralJson(text: string): boolean {
  let hasProtoKey = false;
  try {
    JSON.parse(text, (key) => void (hasProtoKey ||= key === "__proto__"));
  } catch {
    return false;
  }
  return !hasProtoKey;
}

/**
 * The loader of a JSON file. One that is not valid throws when it is loaded, as in Node. The variable has no type, so a
 * TypeScript importer can read any member.
 */
export function jsonLoader(json: string): string {
  const text = json.trim();
  return `let __cjs_value;
export function __cjs_load() {
  return (__cjs_value ??= ${isLiteralJson(text) ? text : `JSON.parse(${JSON.stringify(text)})`});
}
`;
}

/**
 * What an ES module imports of a CommonJS file: `module.exports` as the default, and the names Node finds in it. As in
 * Node, each is read once, when the file has run, and is undefined if it is no own property or its getter throws.
 */
export function commonJsFacade(loaderSpecifier: string, names: Iterable<string>): string {
  const reads: string[] = [];
  const exported = ["__cjs_exports as default"];
  for (const name of names) {
    if (name === "default") continue;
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

const declaredNames = (statement: ts.Statement): readonly (ts.Node | undefined)[] =>
  ts.isVariableStatement(statement)
    ? statement.declarationList.declarations.map(({ name }) => name)
    : ts.isFunctionDeclaration(statement)
      ? [statement.name]
      : [];

/** What only a file has that js2 made of a CommonJS module: `rewriteCjsRequire` or one of the loaders above. */
const COMMONJS_MARKS: ReadonlySet<string> = new Set([DEFAULT_EXPORT, LOADER_EXPORT]);

/** (#9710) Whether `name` is the `module` or `exports` that js2 gives a CommonJS module, and no parameter of its own. */
export function isModuleObject(name: ts.Identifier): boolean {
  if (name.text !== "module" && name.text !== "exports") return false;
  const hasParameter = (node: ts.Node): node is ts.SignatureDeclaration =>
    ts.isFunctionLike(node) && node.parameters.some(({ name: of }) => ts.isIdentifier(of) && of.text === name.text);
  const owner = ts.findAncestor(name, hasParameter);
  if (owner && !(owner.name && ts.isIdentifier(owner.name) && owner.name.text === COMMONJS_BODY)) return false;
  return name
    .getSourceFile()
    .statements.flatMap(declaredNames)
    .some((of) => of !== undefined && ts.isIdentifier(of) && COMMONJS_MARKS.has(of.text));
}
