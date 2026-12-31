// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { brotliDecompressSync } from "node:zlib";
import { RunningInterpreter } from "../../../src/compiler/python-interpreter/instance.ts";
import { interpreterMemory } from "../../../src/link/shared-snapshot.ts";

export const VERSION = "3.14.6";
export const REQUEST_BYTES = 256;
const LIBRARY = "python/lib/python3.14/";
const asset = (name) => readFileSync(new URL("../../../third_party/cpython/" + name, import.meta.url));

function verifiedFiles(root, expected, label) {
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
  if (digest !== expected) throw new Error(`Expected ${label} (received ${files.size} files, ${digest})`);
  return files;
}

export function readLibrary(root, hashlibData) {
  const files = verifiedFiles(
    root,
    "d3a847b3668312812f53316f112057baa699eb7792a520b7c03dda8e1c597b7c",
    `CPython ${VERSION} Lib/`,
  );
  // test.support.open_urlresource looks in test/data before it tries the network.
  if (hashlibData !== undefined) {
    const vectors = verifiedFiles(
      hashlibData,
      "523306b59336839419c1d5027194a2f51630c787e5a701c057e992e3e86ad583",
      "pythontestdotnet www/hashlib/",
    );
    for (const [name, data] of vectors) files.set("test/data/" + name, data);
  }
  return files;
}

const digest = (data) => createHash("sha256").update(data).digest("hex");

/** Load side modules only with their matching reactor. A prelinked build brings its own platform settings. */
export function testRuntime(directory, interpreter) {
  if (directory !== undefined && interpreter !== undefined)
    throw new Error("Choose either --interpreter or --test-modules");
  const folder = interpreter ?? directory;
  const read = folder === undefined ? asset : (file) => readFileSync(join(folder, file));
  const extensions = new Map();
  if (directory !== undefined) {
    const list = new URL("../../../scripts/cpython-interpreter/test-modules.txt", import.meta.url);
    for (const name of readFileSync(list, "utf8").trim().split(/\s+/)) extensions.set(name, read(name + ".so"));
  }
  const binary = read("interpreter.wasm");
  // The threaded ABI has its own sysconfig and threading capabilities.
  const bundled = interpreter !== undefined || (directory !== undefined && interpreterMemory(binary));
  const library = (bundled ? read : asset)("interpreter-library.json.br");
  const prelinked =
    interpreter === undefined ? undefined : { interpreterSha256: digest(binary), librarySha256: digest(library) };
  return { binary, library, extensions, prelinked };
}

export function snapshot(files, directory, interpreter) {
  return programSnapshot(testRuntime(directory, interpreter), files, new URL("./driver.py", import.meta.url));
}

/** The CPython suite and the standalone guest checks use the same startup and bytecode cache. */
export async function programSnapshot({ binary, library, extensions, prelinked }, files, source) {
  const runtime = await RunningInterpreter.open(binary);
  const bundled = JSON.parse(brotliDecompressSync(library).toString());
  // Keep the configuration and platform modules that only the WASI build provides.
  let tzdataVersion;
  for (const [path, data] of Object.entries(bundled)) {
    if (files.has(path)) continue;
    if (/^tzdata-[^/]+\.dist-info\/METADATA$/.test(path)) tzdataVersion = /^Version: (.+)$/m.exec(data)?.[1];
    runtime.addFile(LIBRARY + path, Buffer.from(data));
  }
  for (const [path, data] of files) runtime.addFile(LIBRARY + path, data);
  runtime.start(new Map([...extensions].map(([name, data]) => [LIBRARY + name + ".so", data])));
  runtime.addFile("program/main.py", readFileSync(source));
  const address = runtime.addFile("program/request", new Uint8Array(REQUEST_BYTES));
  runtime.setMain("/program/main.py");
  const saved = await runtime.withBytecode([]);
  return { binary: saved.stored(), address, testModules: [...extensions.keys()], prelinked, tzdataVersion };
}
