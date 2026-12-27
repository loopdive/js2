// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// run-on-ir-path.ts <source text> [options as JSON]: compiles a TypeScript program on the default path and runs it, for a program that needs
// more memory than a test worker has. Prints JSON: what the program prints, and the compiler's errors.

import { compile } from "../../src/index.js";
import { buildCompiledImports } from "../../src/runtime.js";
import { drainAndCaptureNativeStdout } from "../../scripts/test262-native-drain.mjs";

process.env.JS2WASM_DEFAULT_PATH = ""; // Tests name the legacy path there.
const result = await compile(process.argv[2]!, JSON.parse(process.argv[3] ?? "{}"));
const { success, binary, errors } = result;
const report = (printed: string) =>
  console.log(JSON.stringify({ printed, errors: errors.filter(({ severity }) => severity === "error") }));
if (success) {
  const imports = buildCompiledImports(result, { dateNow: Date.now });
  const instance = new WebAssembly.Instance(new WebAssembly.Module(binary as BufferSource), imports as object);
  imports.setInstance!(instance);
  // Its timers keep this process going.
  process.once("exit", () => {
    let printed = "";
    const lost = drainAndCaptureNativeStdout(instance.exports, [], (line: string) => (printed += `${line}\n`));
    if (lost) printed += String(lost);
    report(printed);
  });
} else report("");
