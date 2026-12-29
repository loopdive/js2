// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// Writes CPython's `Lib/` as one compressed JSON file. Usage: library.mjs <Lib> <file> [WASI build folder]
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { brotliCompressSync, constants } from "node:zlib";

/** What a program without a window, a terminal and other programs cannot use, and the texts of `help()`. */
const LEFT_OUT =
  /^(?:test|idlelib|tkinter|turtledemo|ensurepip|venv|pydoc_data|__phello__|curses|site-packages)\/|^turtle\.py$/;

// build.sh keeps cpython-<version>/Lib and interpreter/ under the same work folder.
const [, , folder, target, build = resolve(folder, "../../interpreter")] = process.argv;
const paths = readdirSync(folder, { recursive: true })
  .map((path) => path.replaceAll("\\", "/"))
  .filter((path) => /\.(?:py|txt)$/.test(path) && !LEFT_OUT.test(path))
  .sort();
const library = Object.fromEntries(paths.map((path) => [path, readFileSync(`${folder}/${path}`, "utf8")]));
const settings = fileURLToPath(new URL("build_settings.py", import.meta.url));
Object.assign(library, JSON.parse(execFileSync("python3.14", ["-I", settings, build], { encoding: "utf8" })));
// Modules that CPython has in C, for a library that a program here has no use for.
const own = new URL("library/", import.meta.url);
for (const name of readdirSync(own)) library[name] = readFileSync(new URL(name, own), "utf8");
const text = Buffer.from(JSON.stringify(library));
const { BROTLI_PARAM_LGWIN, BROTLI_PARAM_SIZE_HINT } = constants;
const params = { [BROTLI_PARAM_LGWIN]: 24, [BROTLI_PARAM_SIZE_HINT]: text.length };
writeFileSync(target, brotliCompressSync(text, { params }));
