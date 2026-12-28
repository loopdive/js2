// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { brotliDecompressSync } from "node:zlib";
import { RunningInterpreter } from "../../../src/compiler/python-interpreter/instance.ts";

export const VERSION = "3.14.6";
export const REQUEST_BYTES = 256;
const LIBRARY = "python/lib/python3.14/";
const asset = (name) => readFileSync(new URL("../../../third_party/cpython/" + name, import.meta.url));

export function readLibrary(root) {
  const paths = readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => relative(root, join(entry.parentPath, entry.name)).split(sep).join("/"))
    .filter((path) => !path.split("/").includes("__pycache__"))
    .sort();
  const files = new Map();
  const hash = createHash("sha256");
  for (const path of paths) {
    const data = readFileSync(join(root, path));
    hash.update(path + "\0" + data.length + "\0").update(data);
    files.set(path, data);
  }
  const digest = hash.digest("hex");
  if (digest !== "d3a847b3668312812f53316f112057baa699eb7792a520b7c03dda8e1c597b7c")
    throw new Error(`Expected CPython ${VERSION} Lib/ (received ${files.size} files, ${digest})`);
  return files;
}

export async function snapshot(files) {
  const runtime = await RunningInterpreter.open(asset("interpreter.wasm"));
  const bundled = JSON.parse(brotliDecompressSync(asset("interpreter-library.json.br")).toString());
  // Keep the configuration and platform modules that only the WASI build provides.
  for (const [path, text] of Object.entries(bundled)) {
    if (!files.has(path)) runtime.addFile(LIBRARY + path, Buffer.from(text));
  }
  for (const [path, data] of files) runtime.addFile(LIBRARY + path, data);
  runtime.start(new Map());
  runtime.addFile("program/main.py", readFileSync(new URL("./driver.py", import.meta.url)));
  const address = runtime.addFile("program/request", new Uint8Array(REQUEST_BYTES));
  runtime.setMain("/program/main.py");
  return { binary: runtime.stored(), address };
}
