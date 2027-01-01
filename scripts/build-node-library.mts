// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Writes the files of Node's library that the compiler ships, `src/node-library/generated/node-files.ts`: Node's own at
 * the commit of `scripts/node-tests/pin.json`, without comments and cut down to what the modules of
 * `shipped-modules.ts` reach, and js2's part of Node (`scripts/node-lib/runtime/`). `--check` only says whether the file is
 * current.
 *
 *   node scripts/node-tests/fetch.mjs && npx tsx scripts/build-node-library.mts [--check]
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

import { format, resolveConfig } from "prettier";

import { PROCESS_MODULES } from "../src/node-library/command-process.ts";
import { LEAN_PARTS } from "../src/node-library/lean-http.ts";
import { shippedFiles, wholeModules } from "../src/node-library/library-text.ts";
import { NAVIGATOR } from "../src/node-library/module-names.ts";
import { SHIPPED_MODULES } from "../src/node-library/shipped-modules.ts";
import { WASI_PARTS } from "../src/node-library/wasi-library.ts";
import { NodeLibrary, standInsHash } from "./node-lib/lib-source.mts";
import { checkMembers, moduleMembers, provides } from "./node-lib/program.mts";
import { withoutComments } from "./node-lib/without-comments.mts";
import { CHECKOUT, PIN } from "./node-tests/fetch.mjs";

/** What the program of a module or a global loads. */
const LOADED = [...SHIPPED_MODULES, NAVIGATOR];

const OUTPUT = fileURLToPath(new URL("../src/node-library/generated/node-files.ts", import.meta.url));

function generated(): string {
  const library = new NodeLibrary(CHECKOUT);
  const lacking = library.bindingNames().filter((name) => library.runtime(`bindings/${name}`) === undefined);
  if (lacking.length > 0)
    throw new Error(`${CHECKOUT} is old: run scripts/node-tests/fetch.mjs (${lacking.join(", ")})`);
  const missing = LOADED.filter((id) => !provides(library, id));
  if (missing.length > 0) throw new Error(`js2 does not provide ${missing.join(", ")}`);
  // CommonJS globals need the Web Crypto and Web Streams constructors and internal/util's lazy getter.
  const modules = wholeModules([...LOADED, ...PROCESS_MODULES, "internal/crypto/webcrypto", "stream/web"]);
  const whole = shippedFiles(library, modules, () => true, ["globals"]);
  // Where a program asks for less than all, a stand-in is there for Node's file.
  const standIns = whole.files.map(({ id }) => library.file(id)!).filter(({ standIn }) => standIn);
  const alone = LOADED.map((id) => shippedFiles(library, wholeModules([id]), () => false));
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
// THIRD_PARTY_NOTICES.md. Written by scripts/build-node-library.mts. Do not edit.
${constant("FILES", [...texts(false), ["internal/per_context/primordials", withoutComments(library.primordialsSource())]])}
${constant("STAND_INS", texts(true))}
${constant(
  "RUNTIME",
  runtime.map((name) => [name, library.runtime(name)!]),
)}
/** By a module that a program can import: the members its namespace has. */
export const MEMBERS: Readonly<Record<string, readonly string[]>> = ${JSON.stringify(
    Object.fromEntries(LOADED.map((id) => [id, moduleMembers(library, id)])),
  )};

export const MODULE_IDS: readonly string[] = ${JSON.stringify(library.ids())};

/** Of the uncut files in scripts/node-lib/runtime/lib/, for a test that says when this file is old. */
export const STAND_INS_HASH = ${JSON.stringify(standInsHash())};
`;
}

const text = await format(generated(), { ...(await resolveConfig(OUTPUT)), filepath: OUTPUT });
let current: string | undefined;
try {
  current = readFileSync(OUTPUT, "utf8");
} catch {
  // Not written yet.
}
if (!process.argv.includes("--check")) {
  mkdirSync(dirname(OUTPUT), { recursive: true });
  writeFileSync(OUTPUT, text);
} else if (current !== text) {
  console.error(`${OUTPUT} is not current: run npx tsx scripts/build-node-library.mts`);
  process.exitCode = 1;
}
