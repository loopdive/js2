// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9316) The program inside the `js2` executable, which scripts/build-js2-executable.mjs makes: `js2 file.js` runs a
// JavaScript file like the command line of any other engine. The build runs this file once and stores the started
// compiler, so that a start of the executable does not load it again.
import { writeSync } from "node:fs";
import { startupSnapshot } from "node:v8";
import { preloadLibFiles } from "../src/checker/index.ts";
import { compileProgram, runProgram } from "../src/run/run-program.ts";
import { TEST262_REALM_LIBRARIES } from "./test262-realm-libraries.mjs";

const USAGE = `Usage: js2 [--module] <file.js>

Compiles a JavaScript file to WebAssembly and runs it.

  --module       The file is a module; otherwise it is a script
  --version      Print the version
  -h, --help     Show this help`;

async function main(args) {
  if (args.includes("--version")) return writeSync(1, `${JS2_VERSION}\n`);
  if (args.includes("--help") || args.includes("-h")) return writeSync(1, `${USAGE}\n`);
  const files = args.filter((arg) => !arg.startsWith("-"));
  const unknown = args.find((arg) => arg.startsWith("-") && arg !== "--module");
  if (unknown !== undefined || files.length !== 1) {
    writeSync(2, `${unknown === undefined ? "" : `js2: unknown option ${unknown}\n`}${USAGE}\n`);
    process.exitCode = 2;
    return;
  }
  const request = { file: files[0], module: args.includes("--module"), libraries: TEST262_REALM_LIBRARIES };
  const output = { out: (text) => writeSync(1, text), err: (text) => writeSync(2, text) };
  try {
    process.exitCode = await runProgram(request, output);
  } catch (error) {
    writeSync(2, `js2: ${error instanceof Error ? error.message : error}\n`);
    process.exitCode = 1;
  }
}

// The compiler reads what the built-ins are from the TypeScript package, which is not beside the executable.
preloadLibFiles(TYPESCRIPT_LIBRARY);

// What the first compile reads and builds is stored with it.
const FIRST_PROGRAM = "console.log('' + [1].map((x) => x + 1));";
compileProgram(
  { entry: "first.js", linked: { "first.js": FIRST_PROGRAM }, importable: [], linksModules: false },
  { module: false, libraries: TEST262_REALM_LIBRARIES },
).then(({ success, errors }) => {
  if (!success) throw new Error(`the first program does not compile: ${errors[0]?.message}`);
});

// An executable's arguments start after its own path, which Node gives twice.
startupSnapshot.setDeserializeMainFunction(() => main(process.argv.slice(2)));
