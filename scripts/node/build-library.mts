// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Writes the files of Node's library that the compiler ships in `src/node/library/generated/`: Node's own at
 * the commit of `scripts/node/tests/pin.json`, without comments and cut down to what the modules of
 * `shipped-modules.ts` reach, and js2's part of Node (`scripts/node/lib/runtime/`). `--check` only says whether the file is
 * current.
 *
 *   node scripts/node/tests/fetch.mjs && npx tsx scripts/node/build-library.mts [--check]
 */
import { fileURLToPath } from "node:url";
import { writeGenerated } from "../lib/generated-library.mjs";
import { PROCESS_MODULES } from "../../src/node/library/command-process.ts";
import { LEAN_PARTS } from "../../src/node/library/lean-http.ts";
import {
  libraryPrimordials,
  own,
  shippedFiles,
  wholeModules,
  wrapLibraryFile,
} from "../../src/node/library/library-text.ts";
import { SHIPPED_MODULES } from "../../src/node/library/shipped-modules.ts";
import { WASI_PARTS } from "../../src/wasi/node-library.ts";
import { NodeLibrary, standInsHash } from "./lib/lib-source.mts";
import { checkMembers, loadForInspection, moduleMembers, provides } from "./lib/program.mts";
import { experimentalWarning, packageResolution, requireAddress } from "./lib/package-resolution.mts";
import { withoutComments } from "./lib/without-comments.mts";
import { CHECKOUT, PIN } from "./tests/fetch.mjs";

const output = (name: string) => fileURLToPath(new URL(`../../src/node/library/generated/${name}.ts`, import.meta.url));

function generated(library: NodeLibrary): string {
  const lacking = library.bindingNames().filter((name) => library.runtime(`bindings/${name}`) === undefined);
  if (lacking.length > 0)
    throw new Error(`${CHECKOUT} is old: run scripts/node/tests/fetch.mjs (${lacking.join(", ")})`);
  const missing = [...SHIPPED_MODULES].filter((id) => !provides(library, id));
  if (missing.length > 0) throw new Error(`js2 does not provide ${missing.join(", ")}`);
  // CommonJS globals need the Web Crypto and Web Streams constructors and internal/util's lazy getter.
  const modules = wholeModules([...SHIPPED_MODULES, ...PROCESS_MODULES, "internal/crypto/webcrypto", "stream/web"]);
  const whole = shippedFiles(library, modules, () => true, ["globals"]);
  // Where a program asks for less than all, a stand-in is there for Node's file.
  const standIns = whole.files.map(({ id }) => library.file(id)!).filter(({ standIn }) => standIn);
  const alone = [...SHIPPED_MODULES].map((id) => shippedFiles(library, wholeModules([id]), () => false));
  const files = [
    ...whole.files.filter(({ standIn }) => !standIn),
    // Whole: each program reaches other members of it.
    ...standIns,
  ];
  checkMembers(library, files);
  const asked = new Set([whole, ...alone].flatMap(({ bindings }) => bindings.map(({ name }) => name)));
  const runtime = [
    "entry",
    "loader",
    "process",
    ...[...asked].sort().map((name) => `bindings/${name}`),
    ...library.partsIn(LEAN_PARTS),
    ...library.partsIn(WASI_PARTS),
  ];
  const constant = (name: string, entries: readonly (readonly [string, string])[]): string =>
    `export const ${name}: Readonly<Record<string, string>> = {\n${entries
      .map(([key, text]) => `  ${JSON.stringify(key)}: ${JSON.stringify(text)},\n`)
      .join("")}};\n`;
  const texts = (standIn: boolean) =>
    files.filter((file) => file.standIn === standIn).map(({ id, text }) => [id, withoutComments(text)] as const);
  return `// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// The texts of FILES are from Node.js, commit ${PIN.commit}: copyright Node.js contributors, MIT licence, see
// THIRD_PARTY_NOTICES.md. Written by scripts/node/build-library.mts. Do not edit.
// scripts/node/lib/runtime/lib SHA-256: ${standInsHash()}
${constant("FILES", [...texts(false), ["internal/per_context/primordials", withoutComments(library.primordialsSource())]])}
${constant("STAND_INS", texts(true))}
${constant(
  "RUNTIME",
  runtime.map((name) => [name, library.runtime(name)!]),
)}
/** By a module that a program can import: the members its namespace has. */
export const MEMBERS: Readonly<Record<string, readonly string[]>> = ${JSON.stringify(
    Object.fromEntries([...SHIPPED_MODULES].map((id) => [id, moduleMembers(library, id)])),
  )};

export const MODULE_IDS: readonly string[] = ${JSON.stringify(library.ids())};
`;
}

// Fetch needs the whole processor. The public Node modules only reach percentDecode.
// Supply its byte codecs from the web library so a data URL never loads node:buffer.
function dataURL(library: NodeLibrary): string {
  const mime = library.file("internal/mime")!;
  const data = library.file("internal/data_url")!;
  const factory = `function makeDataURLProcessor(dependencies) {
${libraryPrimordials(library, [mime, data])}
function load(initialize) {
  const module = { exports: {} };
  initialize(module.exports, name => {
    if (!Object.hasOwn(dependencies, name)) throw new Error("Missing data URL dependency " + name);
    return dependencies[name];
  }, module, undefined, undefined, primordials);
  return module.exports;
}
dependencies["internal/mime"] = load(${wrapLibraryFile(mime.text)});
return load(${wrapLibraryFile(data.text)}).dataURLProcessor;
}`;
  return `// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// Node.js commit ${PIN.commit}, copyright Node.js contributors, MIT licence.
// See THIRD_PARTY_NOTICES.md. Written by scripts/node/build-library.mts. Do not edit.
export const NODE_DATA_URL = ${JSON.stringify(withoutComments(factory) + "\n")};
`;
}

// Keep the project resolver independent of the full multi-megabyte Node library.
function commonJs(library: NodeLibrary): string {
  // Derive the public spellings from the target Node, including scheme-only
  // modules. Browser builds have no host node:module to consult at link time.
  const { isBuiltin } = loadForInspection(library, "module") as typeof import("node:module");
  const names = library
    .ids()
    .flatMap((id) => [id, "node:" + id])
    .filter(isBuiltin);
  return `// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// Includes Node.js package resolution from commit ${PIN.commit} (MIT, see THIRD_PARTY_NOTICES.md).
// Written by scripts/node/build-library.mts. Do not edit.
export const EXPERIMENTAL_WARNING = ${JSON.stringify(experimentalWarning(library))};
export const REQUIRE_ADDRESS = ${JSON.stringify(requireAddress(library))};
export const GUEST_PACKAGES = ${JSON.stringify(packageResolution(library))};
export const GUEST_BUILTINS: ReadonlySet<string> = new Set(${JSON.stringify(names)});
export const IMPORT_TRACE = ${JSON.stringify(own(library, "import-trace"))};
export const REQUIRE_TRACE = ${JSON.stringify(own(library, "require-trace"))};
export const COMMONJS_LOAD = ${JSON.stringify(own(library, "commonjs-load"))};
export const GUEST_EXPORTS = ${JSON.stringify(own(library, "guest-exports"))};
export const GUEST_ESM = ${JSON.stringify(own(library, "guest-esm"))};
export const WRITTEN_MODULES = ${JSON.stringify(own(library, "written-modules"))};
`;
}

const library = new NodeLibrary(CHECKOUT);
await writeGenerated(
  [
    { path: output("node-files"), text: generated(library) },
    { path: output("data-url"), text: dataURL(library) },
    { path: output("commonjs"), text: commonJs(library) },
  ],
  "--import tsx scripts/node/build-library.mts",
);
