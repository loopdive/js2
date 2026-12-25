// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9322) Child process: compile one program with one bundled compiler.
//
//   node compile.mjs <compiler.mjs> <program> <out.wasm>
import { writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

import { programNamed } from "./programs.mjs";

const [compilerPath, name, out] = process.argv.slice(2);
const result = await programNamed(name).compile(await import(pathToFileURL(compilerPath).href));
if (!result.success) throw new Error(result.errors.map((error) => error.message).join("\n"));
writeFileSync(out, result.binary);
