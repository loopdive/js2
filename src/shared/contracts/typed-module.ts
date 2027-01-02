// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9014) A file imported as something other than JavaScript (`with { type: "json" }`, §16.2.1.7 synthetic modules).
 * Who loads a program's files supplies it as a JavaScript module whose default export is its value, under a name of its
 * own: a file is one module per type, so the text of `a.js` is another module than `a.js`.
 *
 * This file imports nothing, so the test262 scripts load it as it stands.
 */
export type ModuleType = "json" | "text" | "bytes";

export const MODULE_TYPES: readonly ModuleType[] = ["json", "text", "bytes"];

const SUFFIX = /\?(?:type=(json|text|bytes)|goal=module)\.js$/;

/**
 * (#9203) The name of the module `file` is where the program runs it as a Script too: an `import()` of the entry's own
 * file evaluates it once more, as another module than the Script that runs.
 */
export const moduleBesideScript = (file: string): string => `${file}?goal=module.js`;

/** The name of the module `file` is under `type`; a specifier is spelled as a file is. */
export const typedModuleName = (file: string, type: ModuleType): string => `${file}?type=${type}.js`;

/** The name of the module that an `import` of `file` reaches, where the file itself is one a `require` loads. */
export const importedCommonJsName = (file: string): string => `${file}.__import.js`;

/**
 * Whether a project's loader supplies the module `name` from a `.json` file: under the file's own name, or (#9389) as
 * what an `import` of it reaches.
 */
export const isJsonFileModule = (name: string): boolean => /\.json(\.ts|\.__import\.js)?$/.test(name);

/** The type a module's name states; undefined: it is JavaScript. */
export const moduleTypeOf = (name: string): ModuleType | undefined => SUFFIX.exec(name)?.[1] as ModuleType | undefined;

/**
 * The types an import may ask for to get the module, "" for none. A project's JSON file answers with and
 * without its type.
 */
export const requestableTypesOf = (name: string): readonly (ModuleType | "")[] =>
  isJsonFileModule(name) ? ["", "json"] : [moduleTypeOf(name) ?? ""];

export const answersType = (name: string, type: ModuleType | "javascript"): boolean =>
  requestableTypesOf(name).includes(type === "javascript" ? "" : type);

/** The file a module's name stands for. */
export const moduleFile = (name: string): string => name.replace(SUFFIX, "");

/** (#9725) How a file is read for {@link typedModuleSource}: a bytes module as one character for each byte. */
export const typedModuleEncoding = (type: ModuleType | undefined): "utf8" | "latin1" =>
  type === "bytes" ? "latin1" : "utf8";

/**
 * The JavaScript of `file` under `type`, whose content is `text` ({@link typedModuleEncoding}). (#9725) A bytes module is
 * a Uint8Array on an immutable ArrayBuffer (CreateBytesModule), made when the module runs. What is no JSON becomes a
 * module that parses and cannot be linked, a SyntaxError of the same phase (ParseJSONModule runs at the load): it
 * re-exports a name it does not export.
 */
export function typedModuleSource(file: string, text: string, type: ModuleType): string {
  if (type === "bytes")
    return moduleOf(
      `new Uint8Array(Uint8Array.fromBase64(${JSON.stringify(btoa(text))}).buffer.transferToImmutable())`,
    );
  const content = text.replace(/^\uFEFF/, "");
  if (type === "text") return moduleOf(JSON.stringify(content));
  let value: unknown;
  try {
    value = JSON.parse(content);
  } catch {
    const itself = JSON.stringify(`./${file.replace(/^.*\//, "")}`);
    return `export { isNoJson as default } from ${itself} with { type: "json" };\n`;
  }
  return moduleOf(literal(value));
}

const moduleOf = (value: string): string => `const value = ${value};\nexport { value as default };\n`;

/** The expression that makes `value`, an answer of `JSON.parse`. */
function literal(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(literal).join(", ")}]`;
  if (typeof value === "object" && value !== null) return `({ ${Object.entries(value).map(property).join(", ")} })`;
  return jsonPrimitive(value);
}

/** JavaScript spelling of a JSON primitive, shared with the CommonJS loader. */
export function jsonPrimitive(value: unknown): string {
  if (typeof value !== "number") return JSON.stringify(value);
  // What `JSON.stringify` loses: -0, and a number too large, which reads as an infinity.
  return Object.is(value, -0) ? "-0" : String(value).replace("Infinity", "1e999");
}

/** A plain `"__proto__": value` would set the prototype. */
export const jsonKey = (key: string): string => (key === "__proto__" ? `["__proto__"]` : JSON.stringify(key));

const property = ([key, value]: [string, unknown]): string => `${jsonKey(key)}: ${literal(value)}`;
