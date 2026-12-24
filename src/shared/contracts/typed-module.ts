// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9014) A file imported as something other than JavaScript (`with { type: "json" }`, §16.2.1.7 synthetic modules).
 * Who loads a program's files supplies it as a JavaScript module whose default export is its value, under a name of its
 * own: a file is one module per type, so the text of `a.js` is another module than `a.js`.
 *
 * This file imports nothing, so the test262 scripts load it as it stands.
 */
export type ModuleType = "json" | "text";

export const MODULE_TYPES: readonly ModuleType[] = ["json", "text"];

const SUFFIX = /\?type=(json|text)\.js$/;

/** The name of the module `file` is under `type`; a specifier is spelled as a file is. */
export const typedModuleName = (file: string, type: ModuleType): string => `${file}?type=${type}.js`;

/** The type a module's name states; undefined: it is JavaScript. */
export const moduleTypeOf = (name: string): ModuleType | undefined => SUFFIX.exec(name)?.[1] as ModuleType | undefined;

/** The file a module's name stands for. */
export const moduleFile = (name: string): string => name.replace(SUFFIX, "");

/** What stands for a file that is no JSON: a module that is a SyntaxError too, and names the reason. */
const NOT_JSON = "let notJson; let notJson; export default notJson;\n";

/** The JavaScript of the module `text` is under `type`. */
export function typedModuleSource(text: string, type: ModuleType): string {
  if (type === "text") return moduleOf(JSON.stringify(text));
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return NOT_JSON;
  }
  return moduleOf(literal(value));
}

const moduleOf = (value: string): string => `const value = ${value};\nexport { value as default };\n`;

/** The expression that makes `value`, an answer of `JSON.parse`. */
function literal(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(literal).join(", ")}]`;
  if (typeof value === "object" && value !== null) return `({ ${Object.entries(value).map(property).join(", ")} })`;
  return Object.is(value, -0) ? "-0" : JSON.stringify(value);
}

/** A plain `"__proto__": value` would set the prototype. */
const property = ([key, value]: [string, unknown]): string =>
  `${key === "__proto__" ? `["__proto__"]` : JSON.stringify(key)}: ${literal(value)}`;
