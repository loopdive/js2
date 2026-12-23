// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8712 — compile one program on the Prepared path and run it, in a process of its own, with the compiler as the bundle
// that the test262 workers load. vitest needs half a minute to load the compiler from its source.
// Reads `{ source, options }` from standard input and writes a `BundledRun` (./bundled-compiler.ts) to standard output.
import { readFileSync } from "node:fs";
import {
  compile,
  instantiatePreparedArtifact,
  requiredPreparedAbortBodies,
  requiredPreparedEmission,
} from "../../scripts/compiler-bundle.mjs";
import { captureNativeStdout } from "../../scripts/test262-native-drain.mjs";

const { source, options } = JSON.parse(readFileSync(0, "utf8"));
const result = await compile(source, options);
const errors = result.errors.filter((error) => error.severity !== "warning").map((error) => error.message);
const lines = [];
let abortBodies = [];
if (errors.length === 0) {
  if (requiredPreparedEmission(result) === undefined)
    throw new Error("the program was not compiled on the Prepared path");
  abortBodies = requiredPreparedAbortBodies(result).map((body) => `${body.name}: ${body.detail}`);
}
if (errors.length === 0 && abortBodies.length === 0) {
  const { exports } = instantiatePreparedArtifact(result).instance;
  exports.__module_init();
  captureNativeStdout(exports, (line) => lines.push(line));
}
process.stdout.write(JSON.stringify({ errors, abortBodies, lines }));
