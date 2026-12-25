// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9316) The program inside the `js2` executable, which scripts/build-js2-executable.mjs makes: `js2 file.js` runs a
// JavaScript file like the command line of any other engine. The build runs this file once and stores the started
// compiler, so that a start of the executable does not load it again.
import { writeSync } from "node:fs";
import { parseArgs } from "node:util";
import { startupSnapshot } from "node:v8";
import { preloadLibFiles } from "../src/checker/index.ts";
import { HOST_IMAGE } from "../src/compiler/library-image.ts";
import { decodeLibrary } from "../src/compiler/program-library.ts";
import { compileProgram, runProgram } from "../src/run/run-program.ts";
import { isBuildPreference } from "../src/shared/contracts/build-preference.ts";
import { compileRealmLibrary } from "../src/test262/compile-realm-library.ts";
import { TEST262_REALM_LIBRARIES } from "./test262-realm-libraries.mjs";

const USAGE = `Usage: js2 [--module] [--prefer <p>] [--times] <file.js>

Compiles a JavaScript file to WebAssembly and runs it.

  --module       The file is a module; otherwise it is a script
  --prefer <p>   'fast' or 'compact' code, or a 'quick-build' without the optimizers, for a program that ends soon
  --times        Print at the end, on stderr, how long compiling and running took
  --version      Print the version
  -h, --help     Show this help`;

const OPTIONS = {
  module: { type: "boolean" },
  prefer: { type: "string" },
  times: { type: "boolean" },
  version: { type: "boolean" },
  help: { type: "boolean", short: "h" },
};

/** What the command line asks for; an Error's message says what is wrong with it. */
function readArguments(args) {
  const { values, positionals } = parseArgs({ args, options: OPTIONS, allowPositionals: true });
  const { module = false, prefer, times, version, help } = values;
  if (prefer !== undefined && !isBuildPreference(prefer)) throw new Error(`unknown preference ${prefer}`);
  if (!version && !help && positionals.length !== 1) throw new Error("one file is needed");
  return { version, help, request: { file: positionals[0], module, prefer, times, libraries, images } };
}

async function main(args) {
  let asked;
  try {
    asked = readArguments(args);
  } catch (error) {
    writeSync(2, `js2: ${error.message}\n${USAGE}\n`);
    process.exitCode = 2;
    return;
  }
  if (asked.version) return writeSync(1, `${JS2_VERSION}\n`);
  if (asked.help) return writeSync(1, `${USAGE}\n`);
  const output = { out: (text) => writeSync(1, text), err: (text) => writeSync(2, text) };
  try {
    process.exitCode = await runProgram(asked.request, output);
  } catch (error) {
    writeSync(2, `js2: ${error instanceof Error ? error.message : error}\n`);
    process.exitCode = 1;
  }
}

// The compiler reads what the built-ins are from the TypeScript package, which is not beside the executable.
preloadLibFiles(TYPESCRIPT_LIBRARY);

// Compiled here once, instead of from its text for every program that names it.
const libraries = [];
const images = [];
async function prepare() {
  const host = decodeLibrary(await compileRealmLibrary(HOST_IMAGE.text));
  images.push({ source: HOST_IMAGE, load: () => host });
  for (const { library, text } of TEST262_REALM_LIBRARIES) {
    const compiled = decodeLibrary(await compileRealmLibrary(text));
    libraries.push({ library, kind: "compiled", load: () => compiled, text });
  }
  // What the first compile reads and builds is stored with it.
  const first = "console.log('' + [1].map((x) => x + 1));";
  const { success, errors } = await compileProgram(
    { entry: "first.js", linked: { "first.js": first }, importable: {}, linksModules: false },
    { module: false, libraries },
  );
  if (!success) throw new Error(`the first program does not compile: ${errors[0]?.message}`);
}
prepare();

// An executable's arguments start after its own path, which Node gives twice.
startupSnapshot.setDeserializeMainFunction(() => main(process.argv.slice(2)));
