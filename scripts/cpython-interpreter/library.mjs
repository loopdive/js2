// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// Writes CPython's `Lib/` as one compressed JSON file. Usage: library.mjs <Lib> <file> [WASI build folder]
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { brotliCompressSync, constants } from "node:zlib";

/** What a program without a window, a terminal and other programs cannot use. */
const LEFT_OUT = /^(?:test|idlelib|tkinter|turtledemo|ensurepip|venv|__phello__|curses|site-packages)\/|^turtle\.py$/;

// build.sh keeps cpython-<version>/Lib and interpreter/ under the same work folder.
const [, , folder, target, build = resolve(folder, "../../interpreter")] = process.argv;
const paths = readdirSync(folder, { recursive: true })
  .map((path) => path.replaceAll("\\", "/"))
  .filter((path) => /\.(?:py|txt|css)$/.test(path) && !LEFT_OUT.test(path))
  .sort();
const library = Object.fromEntries(paths.map((path) => [path, readFileSync(`${folder}/${path}`, "utf8")]));
function generated(script, directory) {
  const path = fileURLToPath(new URL(script, import.meta.url));
  const options = { encoding: "utf8", maxBuffer: 4 * 1024 * 1024 };
  return JSON.parse(execFileSync("python3.14", ["-I", path, directory], options));
}
Object.assign(library, generated("build_settings.py", build), generated("package_tzdata.py", resolve(build, "..")));
const text = Buffer.from(JSON.stringify(library));
const { BROTLI_PARAM_LGWIN, BROTLI_PARAM_SIZE_HINT } = constants;
const params = { [BROTLI_PARAM_LGWIN]: 24, [BROTLI_PARAM_SIZE_HINT]: text.length };
writeFileSync(target, brotliCompressSync(text, { params }));
