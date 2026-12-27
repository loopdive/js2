// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// Writes CPython's `Lib/` as one compressed JSON file, `{ "path": "text" }`. Usage: library.mjs <Lib> <file>
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { brotliCompressSync, constants } from "node:zlib";

/** What a program without a window, a terminal and other programs cannot use, and the texts of `help()`. */
const LEFT_OUT =
  /^(?:test|idlelib|tkinter|turtledemo|ensurepip|venv|pydoc_data|_pyrepl|__phello__|curses|site-packages)\/|^turtle\.py$/;

const [, , folder, target] = process.argv;
const paths = readdirSync(folder, { recursive: true })
  .map((path) => path.replaceAll("\\", "/"))
  .filter((path) => /\.(?:py|txt)$/.test(path) && !LEFT_OUT.test(path))
  .sort();
const library = Object.fromEntries(paths.map((path) => [path, readFileSync(`${folder}/${path}`, "utf8")]));
// `sysconfig` imports the settings of CPython's own build, which no program here can build on.
library["_sysconfigdata__wasi_wasm32-wasi.py"] = "build_time_vars = {}\n";
const text = Buffer.from(JSON.stringify(library));
const { BROTLI_PARAM_LGWIN, BROTLI_PARAM_SIZE_HINT } = constants;
const params = { [BROTLI_PARAM_LGWIN]: 24, [BROTLI_PARAM_SIZE_HINT]: text.length };
writeFileSync(target, brotliCompressSync(text, { params }));
