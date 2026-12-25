// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// run-on-ir-path.ts <source text>: compiles a TypeScript program on the default path and runs it, for a program that needs
// more memory than a test worker has. Prints JSON: what the program prints, and the compiler's errors.

import { compile } from "../../src/index.js";
import { drainAndCaptureNativeStdout } from "../../scripts/test262-native-drain.mjs";

process.env.JS2WASM_DEFAULT_PATH = ""; // Tests name the legacy path there.
const { success, binary, errors } = await compile(process.argv[2]!);
let printed = "";
if (success) {
  const { exports } = new WebAssembly.Instance(new WebAssembly.Module(binary as BufferSource), {});
  const lost = drainAndCaptureNativeStdout(exports, [], (line: string) => (printed += `${line}\n`));
  if (lost) printed += String(lost);
}
console.log(JSON.stringify({ printed, errors: errors.filter(({ severity }) => severity === "error") }));
