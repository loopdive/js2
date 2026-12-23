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

import { extractRequireSpecifier } from "./cjs-rewrite.js";
import { resolvesToSourceBinding } from "./ir/analysis/ast-scope.js";
import { forEachOwnScopeUse } from "./shared/body-references-own-this.js";
import { ts } from "./ts-api.js";

interface TextEdit {
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

export interface RequireCall {
  readonly specifier: string;
  readonly call: ts.Node;
}

/** The calls `require("x")` that mean Node's `require`, not a binding of the file. */
export function requireCalls(source: ts.SourceFile): RequireCall[] {
  const calls: RequireCall[] = [];
  const visit = (node: ts.Node): void => {
    const specifier = extractRequireSpecifier(node);
    if (specifier !== null && !resolvesToSourceBinding((node as ts.CallExpression).expression as ts.Identifier))
      calls.push({ specifier, call: node });
    ts.forEachChild(node, visit);
  };
  visit(source);
  return calls;
}

/** `require` for every use that names no linked module: it fails as Node does where a module is missing. */
const MISSING_MODULE = `function require(id) {
  const error = new Error("Cannot find module '" + id + "'");
  error.code = "MODULE_NOT_FOUND";
  throw error;
}
`;

function applyEdits(text: string, edits: readonly TextEdit[]): string {
  let result = "";
  let position = 0;
  for (const { start, end, text: replacement } of [...edits].sort((a, b) => a.start - b.start)) {
    result += text.slice(position, start) + replacement;
    position = end;
  }
  return result + text.slice(position);
}

/** The module's own `this`, which is its first `exports` object. */
function ownThisEdits(source: ts.SourceFile): TextEdit[] {
  const edits: TextEdit[] = [];
  forEachOwnScopeUse(
    [source],
    (node) => node.kind === ts.SyntaxKind.ThisKeyword,
    (use) => void edits.push({ start: use.getStart(source), end: use.end, text: "__cjs_this" }),
  );
  return edits;
}

/** A CommonJS file's text with its `require` calls linked, and what that text needs in front of it. */
function linkSource(source: ts.SourceFile, linked: ReadonlySet<string>) {
  const loaders = new Map([...linked].map((specifier, index) => [specifier, `__cjs_dep${index}`]));
  const calls = requireCalls(source).filter(({ specifier }) => loaders.has(specifier));
  const thisEdits = ownThisEdits(source);
  const callEdits = calls.map(({ specifier, call }) => ({
    start: call.getStart(source),
    end: call.end,
    text: `${loaders.get(specifier)}()`,
  }));
  const usesRequire = [...source.text.matchAll(/\brequire\b/g)].length > calls.length;
  const imports = [...loaders].map(
    ([specifier, loader]) => `import { __cjs_load as ${loader} } from ${JSON.stringify(specifier)};\n`,
  );
  return {
    prelude: imports.join("") + (usesRequire ? MISSING_MODULE : ""),
    // A `#!` line is a comment only at the start of a file.
    text: applyEdits(source.text, [...thisEdits, ...callEdits]).replace(/^#!/, "//"),
    usesThis: thisEdits.length > 0,
  };
}

/**
 * The ES module for the CommonJS file `source`; `linked` holds the specifiers the graph has a module for. It runs the
 * file when it is evaluated itself (`cjs-load-order.ts` says where that is as in Node).
 */
export function evaluatedCommonJs(source: ts.SourceFile, linked: ReadonlySet<string>): string {
  const { prelude, text, usesThis } = linkSource(source, linked);
  return `${prelude}var module = { exports: {} };
var exports = module.exports;
${usesThis ? "const __cjs_this = module.exports;\n" : ""}export function __cjs_load() {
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
  linked: ReadonlySet<string>,
  cycleSpecifier: string | undefined,
): string {
  const { prelude, text, usesThis } = linkSource(source, linked);
  const link =
    cycleSpecifier === undefined
      ? ""
      : `import { __cjs_link } from ${JSON.stringify(cycleSpecifier)};\n__cjs_link(__cjs_load);\n`;
  return `${prelude}${link}var __cjs_module = null;
function __cjs_body(module, exports${usesThis ? ", __cjs_this" : ""}) {
${text}
}
export function __cjs_load() {
  if (__cjs_module === null) {
    __cjs_module = { exports: {} };
    try {
      __cjs_body(__cjs_module, __cjs_module.exports${usesThis ? ", __cjs_module.exports" : ""});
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

/** A JSON file as CommonJS source. An object literal takes `__proto__` for the prototype, `JSON.parse` does not. */
export function jsonAsCommonJs(json: string): string {
  const text = json.trim();
  return `module.exports = ${text.includes("__proto__") ? `JSON.parse(${JSON.stringify(text)})` : text};`;
}

/** What an ES module imports of a CommonJS file: `module.exports` as the default, and the names Node finds in it. */
export function commonJsFacade(loaderSpecifier: string, names: Iterable<string>): string {
  const reads: string[] = [];
  const exported = ["__cjs_exports as default"];
  for (const name of names) {
    if (name === "default") continue;
    const isIdentifier = /^[A-Za-z_$][\w$]*$/.test(name);
    const quoted = JSON.stringify(name);
    exported.push(`__cjs_export${reads.length} as ${isIdentifier ? name : quoted}`);
    reads.push(`const __cjs_export${reads.length} = __cjs_exports${isIdentifier ? `.${name}` : `[${quoted}]`};\n`);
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
