// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The two sides of a package module (#9462): the program that is compiled, and the JavaScript file beside it that makes
 * its functions callable. Numbers are all that crosses: a call goes in as JSON, one code unit at a time, and so does
 * its result come out.
 */
import type { TypedEntryExport } from "../../src/benchmarks/prepared-compile.ts";

export interface PackageFunction {
  readonly is: string;
  readonly parameters: readonly string[];
  readonly example: readonly unknown[];
  readonly host?: string;
}

export interface PackageModule {
  readonly name: string;
  readonly about: string;
  readonly imports: string;
  readonly from?: string;
  readonly replacer?: string;
  readonly functions: Readonly<Record<string, PackageFunction>>;
}

export const PROGRAM_EXPORTS: readonly TypedEntryExport[] = [
  { name: "write", arity: 1 },
  { name: "call", arity: 0 },
  { name: "read", arity: 1 },
];

/** The file of the typed entry in front of the program. */
export const ENTRY = "entry.ts";

export type ModuleExports = Readonly<Record<"write" | "call" | "read", (value?: number) => number>>;

/** Sends a call as JSON through the exports of a module, and answers the JSON that comes back. */
export function callModule(exports: ModuleExports, request: string): string {
  for (let index = 0; index < request.length; index++) exports.write(request.charCodeAt(index));
  const length = exports.call();
  return Array.from({ length }, (_, index) => String.fromCharCode(exports.read(index))).join("");
}

/** The examples as calls, without those whose result depends on the host. */
export const exampleRequests = ({ functions }: PackageModule): string[] =>
  Object.entries(functions)
    .filter(([, { host }]) => !host)
    .map(([name, { example }]) => JSON.stringify([name, example]));

export function programSource({ name, imports, from = name, replacer, functions }: PackageModule): string {
  const table = Object.entries(functions).map(([key, { is }]) => `  ${key}: ${is},`);
  return `import ${imports} from ${JSON.stringify(from)};
const functions = {
${table.join("\n")}
};
let input = "";
let output = "";
function answer() {
  try {
    const [name, args] = JSON.parse(input);
    return { value: functions[name](...args) };
  } catch (error) {
    return { error: error instanceof Error ? { name: error.name, message: error.message } : { message: String(error) } };
  }
}
export function write(unit) {
  input += String.fromCharCode(unit);
  return 0;
}
export function call() {
  output = JSON.stringify(answer()${replacer ? `, ${replacer}` : ""});
  input = "";
  return output.length;
}
export function read(index) {
  return output.charCodeAt(index);
}
`;
}

const LOADER = `const file = new URL("./WASM_FILE", import.meta.url);
const module = await compileFile();
let wasm = (await WebAssembly.instantiate(module)).exports;

async function compileFile() {
  if (file.protocol === "file:") return WebAssembly.compile(await (await import("node:fs/promises")).readFile(file));
  const response = await fetch(file);
  // A browser keeps the machine code for the next visit only when it compiles the response itself.
  return response.headers.get("content-type") === "application/wasm"
    ? WebAssembly.compileStreaming(response)
    : WebAssembly.compile(await response.arrayBuffer());
}

/** Calls a function of the module. Arguments and result are plain data and cross as JSON. */
function call(name, args) {
  const request = JSON.stringify([name, args]);
  let response = "";
  try {
    for (let i = 0; i < request.length; i++) wasm.write(request.charCodeAt(i));
    const length = wasm.call();
    for (let i = 0; i < length; i++) response += String.fromCharCode(wasm.read(i));
  } catch (error) {
    // A trap, such as a full stack, can leave the instance half-way through a call.
    wasm = new WebAssembly.Instance(module).exports;
    throw error;
  }
  const { value, error } = JSON.parse(response);
  if (error) throw Object.assign(new Error(error.message), { name: error.name ?? "Error" });
  return value;
}
`;

/** The file beside the module: loads it in a browser, Node, Deno or Bun, and exports its functions. */
export function loaderSource(pkg: PackageModule, version: string, licenses: string): string {
  const notice = `${pkg.name} ${version}, compiled to WebAssembly by js2 (https://js2wasm.loopdive.com).\n\n${licenses}`;
  const comment = notice.replaceAll("*/", "* /").split("\n");
  const exports = Object.entries(pkg.functions).map(([name, { parameters, host }]) => {
    if (!host) return `export const ${name} = (...args) => call("${name}", args);`;
    const list = parameters.join(", ");
    return `export const ${name} = (${list}) => call("${name}", [${[...parameters, host].join(", ")}]);`;
  });
  return `/*!
${comment.map((line) => ` * ${line}`.trimEnd()).join("\n")}
 */
${LOADER.replace("WASM_FILE", `${pkg.name}.wasm`)}
${exports.join("\n")}
`;
}
