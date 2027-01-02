// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#11069) A program that makes the text of a CommonJS module and loads it, with `_compile` of Node's `Module`. Its
// `require` can answer only modules that the program contains. Code generators name those in their own texts:
//
//     equal.code = 'require("ajv/dist/runtime/equal").default';

import { RUNS_TEXT } from "../node-library/module-names.js";
import { LOADER_EXPORT } from "../shared/contracts/cjs-loader-abi.js";
import { ts } from "../ts-api.js";

/** The specifier under which a file that loads texts imports {@link textModules}. */
export const TEXTS_SPECIFIER = "cjs:texts";

export const loadsTexts = (text: string): boolean => text.includes(RUNS_TEXT);

/** A relative name has another meaning in the place that the text gets. */
const REQUIRE = /\brequire\((["'`])([^"'`\\$\n./][^"'`\\$\n]*)\1\)/g;

/** The packages and modules of Node that the string literals of the file require, were they code. */
export function requiredInTexts(source: ts.SourceFile): ReadonlySet<string> {
  const names = new Set<string>();
  // A quote before `require`, with no line between: most files have none, and need no walk.
  if (!/["'`].*\brequire\(/.test(source.text)) return names;
  const visit = (node: ts.Node): void => {
    if (ts.isStringLiteralLike(node) || ts.isTemplateLiteralToken(node))
      for (const [, , name] of node.text.matchAll(REQUIRE)) names.add(name!);
    ts.forEachChild(node, visit);
  };
  visit(source);
  return names;
}

/**
 * The module that loads texts. They can require the files of the program with the specifiers `linked`, and the modules
 * `ofNode` of Node.
 */
export function textModules(linked: readonly string[], ofNode: readonly string[]): string {
  const quoted = (names: readonly string[]) => names.map((name) => JSON.stringify(name));
  const files = quoted(linked).map((name, index) => ({ name, take: `{ ${LOADER_EXPORT} as file${index} }` }));
  const builtins = quoted(ofNode).map((name, index) => ({ name, take: `builtin${index}` }));
  const loaders = [
    ...files.map(({ name }, index) => `[${name}, () => file${index}()]`),
    ...builtins.map(({ name, take }) => `[${name}, () => ${take}]`),
  ];
  return `// @ts-nocheck
import { Module } from "node:module";
import { dirname } from "node:path";
${[...files, ...builtins].map(({ name, take }) => `import ${take} from ${name};\n`).join("")}
const loaders = new Map([${loaders.join(", ")}]);
Module._load = (request) => {
  const load = loaders.get(request);
  if (load) return load();
  throw new Error("js2 does not have the module '" + request + "' for a text that is known only at run time");
};
Module.prototype.${RUNS_TEXT} = function (text, filename) {
  const require = (id) => this.require(id);
  const run = Function("exports", "require", "module", "__filename", "__dirname", text.replace(/^#!.*/, ""));
  return Reflect.apply(run, this.exports, [this.exports, require, this, filename, dirname(filename)]);
};
`;
}
