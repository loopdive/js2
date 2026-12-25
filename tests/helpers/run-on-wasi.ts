// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// run-on-wasi.ts <program.mjs> <directory>: compiles the program for `target: "wasi"` and runs it in this process, with
// the directory as its root. For a program that needs more memory than a test worker has.

import { readFileSync } from "node:fs";
import { WASI } from "node:wasi";
import { compile } from "../../src/index.js";

const [file, root] = process.argv.slice(2);
const result = await compile(readFileSync(file!, "utf8"), { target: "wasi", ir: true, fileName: "program.js" });
const errors = result.errors.filter(({ severity }) => severity === "error");
if (errors.length > 0) throw new Error(errors.map(({ message }) => message).join("\n"));
const wasi = new WASI({ version: "preview1", returnOnExit: true, args: ["program"], preopens: { "/": root! } });
const module = new WebAssembly.Module(result.binary as BufferSource);
process.exitCode = wasi.start(await WebAssembly.instantiate(module, wasi.getImportObject() as WebAssembly.Imports));
