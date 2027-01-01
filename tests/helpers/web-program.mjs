// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9351) Compiles the program on stdin and prints what its `answer()` says once `start()` is through. A process of its
// own: a program with `Request` takes more memory to compile than a test worker has.
import { text } from "node:stream/consumers";
import { setTimeout } from "node:timers/promises";
import { compile } from "../../src/index.ts";
import { buildCompiledImports, wrapCompiledExports } from "../../src/runtime.ts";

const [, , platform] = process.argv;
const result = await compile(await text(process.stdin), { ir: true, fileName: "main.js", allowJs: true, platform });
if (!result.success || result.errors.length > 0)
  throw new Error(result.errors.map(({ message }) => message).join("\n"));
const imports = buildCompiledImports(result, { dateNow: Date.now });
const { instance } = await WebAssembly.instantiate(result.binary, imports);
imports.setInstance(instance);
const { start, answer } = wrapCompiledExports(result, instance);
start();
for (let waits = 0; answer() === "" && waits < 1000; waits++) await setTimeout(10);
process.stdout.write(answer(), () => process.exit());
