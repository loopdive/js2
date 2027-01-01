// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// Read the C API's actual Wasm types. This intermediate module only describes the archive and is never instantiated.
import { readFileSync, writeFileSync } from "node:fs";

const [, , folder] = process.argv;
const module = new WebAssembly.Module(readFileSync(`${folder}/api.wasm`));
const declarations = JSON.parse(readFileSync(`${folder}/api.json`, "utf8")).inner;
const functions = new Map(declarations.filter((d) => d.kind === "FunctionDecl").map((d) => [d.name, d]));
const symbols = [];
const signatures = new Map();
// Three bits per value, result first. See scalar() in foreign-calls.c.
const kinds = ["", "i32", "i64", "f32", "f64", "void"];
function addSignature(name, type) {
  const { parameters, results } = type;
  const values = [results[0] ?? "void", ...parameters];
  if (values.length > 21 || results.length > 1 || values.some((value) => !kinds.includes(value)))
    throw new Error(`Unsupported C API signature for ${name}`);
  const key = values.reduceRight((n, value) => (n << 3n) | BigInt(kinds.indexOf(value)), 0n);
  signatures.set(key, type);
}
for (const { name, kind, type } of WebAssembly.Module.exports(module)) {
  // The threaded SDK exports its worker entry even for this intermediate link.
  if (kind === "memory" || (kind === "function" && name === "wasi_thread_start")) continue;
  if (!/^_?Py\w+$/.test(name) || !["function", "global"].includes(kind)) throw new Error(`Unexpected export ${name}`);
  symbols.push([name, kind === "function" ? "FUNCTION" : "DATA", type]);
  if (kind === "function") addSignature(name, type);
}
// Scalar C shapes that Python.h does not use, including callback-bearing numerical functions.
for (const type of ["i32", "i64", "f32", "f64"]) {
  for (const parameters of [[type], ["i32", type], [type, "i32"], [...Array(5).fill(type), "i32"]])
    addSignature("scalar", { parameters, results: [type] });
}
addSignature("integration", { parameters: ["f64", "f64", "i32", "i32"], results: ["f64"] });
// Widened integer fields followed by floating-point arguments. The guest passes
// 128-bit long double as two words and returns it through an extra pointer.
for (const result of ["i32", "i64", "f32", "f64"]) {
  const parameters = ["i32", "i32", "i32", "i32", "f32", "f64"];
  addSignature("mixed", { parameters, results: [result] });
  addSignature("mixed", { parameters: [...parameters, "i64"], results: [result] });
}
for (const prefix of [[], ["i32"], ["i64", "i64"], ["i32", "i32", "i32", "i32", "f32"]])
  addSignature("long double", { parameters: ["i32", ...prefix, "i64", "i64"], results: [] });
addSignature("long double", { parameters: ["i32", "f64", "f64"], results: [] });
// Scalar C math functions available in the guest, including their declared arities.
const numeric = [];
for (const [name, decl] of functions) {
  const match = /^(float|double) \(\1(?:, \1){0,2}\)$/.exec(decl.type.qualType);
  if (!match || !/^[a-z][a-z0-9]*$/.test(name)) continue;
  const type = match[1] === "float" ? "f32" : "f64";
  const count = decl.type.qualType.split(",").length;
  const shape = { parameters: Array(count).fill(type), results: [type] };
  addSignature(name, shape);
  symbols.push([name, "FUNCTION", shape]);
  numeric.push(`{api_${name}, ${count}},\n`);
}
writeFileSync(`${folder}/numeric.inc`, numeric.join(""));
for (let count = 0; count <= 10; count++)
  addSignature("indirect record", { parameters: Array(count).fill("i32"), results: [] });
symbols.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
writeFileSync(`${folder}/symbols.inc`, symbols.map(([name, macro]) => `${macro}(${name})\n`).join(""));
writeFileSync(
  `${folder}/variadic.inc`,
  symbols
    .filter(([name]) => functions.get(name)?.variadic)
    .map(([name, , type]) => `{api_${name}, ${type.parameters.length - 1}},\n`)
    .join(""),
);

// A closure address can also be an opaque void*. Convert it only at a declared function-pointer parameter.
const callbacks = [];
for (const [name] of symbols) {
  const parameters = functions.get(name)?.inner?.filter((d) => d.kind === "ParmVarDecl") ?? [];
  for (const [index, { type }] of parameters.entries()) {
    const spelling = type.desugaredQualType ?? type.qualType;
    if (!spelling.includes("(*)")) continue;
    const destructor = /^void \(\*\)\(\w+ \*\)$/.test(spelling);
    callbacks.push(`{api_${name}, ${index}, ${destructor ? 1 : -1}},\n`);
  }
}
writeFileSync(`${folder}/callbacks.inc`, callbacks.join(""));

// Test both the requested type and the table entry. A mismatched call_indirect traps the whole program.
function call([key, { parameters, results }]) {
  const shape = `(${parameters.join(", ")}) -> (${results.join(", ")})`;
  const result = results[0];
  return [
    "block",
    "local.get 1",
    `i64.const ${key}`,
    "i64.ne",
    "br_if 0",
    "local.get 0",
    "table.get __indirect_function_table",
    `ref.test ${shape}`,
    "i32.eqz",
    "br_if 0",
    ...(result ? ["local.get 3"] : []),
    ...parameters.flatMap((type, i) => ["local.get 2", `${type}.load ${8 * i}`]),
    "local.get 0",
    `call_indirect ${shape}`,
    ...(result ? [`${result}.store 0`] : []),
    "i32.const 1",
    "return",
    "end_block",
  ];
}

const instructions = [
  ".tabletype __indirect_function_table, funcref",
  '.section .text.js2_invoke,"",@',
  ".globl js2_invoke",
  ".type js2_invoke,@function",
  "js2_invoke:",
  ".functype js2_invoke (i32, i64, i32, i32) -> (i32)",
  "block",
  "local.get 0",
  "table.size __indirect_function_table",
  "i32.ge_u",
  "br_if 0",
  ...Array.from(signatures).flatMap(call),
  "end_block",
  "i32.const 0",
  "end_function",
];
writeFileSync(`${folder}/ffi-calls.s`, instructions.join("\n") + "\n");
