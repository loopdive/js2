// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// LLVM as an optimizer of a finished module: its functions go to LLVM as text, and what LLVM makes of them takes their
// place in the same module.

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ClangNeeds, type LlvmObjects, run, selectClang } from "../clang.js";
import { decodeModule } from "../decode-module.js";
import { moduleNames } from "../module-to-llvm.js";
import { joinObject } from "./join-object.js";
import { moduleText } from "./module-text.js";
import { TailCalls } from "./tail-calls.js";
import { wasmMachine } from "./wasm-machine.js";

/** Some clang builds lack the WebAssembly target, including older Apple releases. */
const NEEDS: ClangNeeds = {
  oldest: 18,
  target: "wasm32",
  missing:
    "the LLVM optimizer needs clang 18 or newer that can make WebAssembly, and none was found. Install it (on Debian and Ubuntu: apt install clang, on macOS: brew install llvm), or name one in the variable CC",
};

const FLAGS = [
  "-w",
  "--target=wasm32",
  "-c",
  // The module has no library to call.
  "-fno-builtin",
  // Without atomics LLVM can replace a read-modify-write with a load and a store.
  "-matomics",
  "-mbulk-memory",
  "-mmultivalue",
  "-mnontrapping-fptoint",
  "-mreference-types",
  "-msign-ext",
  "-msimd128",
  "-mtail-call",
  "-Xclang",
  "-target-abi",
  "-Xclang",
  "experimental-mv",
  // A table for a `switch` would be data, and the program's memory has no room for any.
  "-mllvm",
  "-switch-to-lookup=false",
];

export type LlvmLevel = "-O1" | "-O2" | "-Oz";

/** Apple clang 21 extracts cold blocks with out parameters passed on a stack in the program's memory.
 * The module has no space for an LLVM stack. Raise the extraction cost above any practical benefit. */
export function llvmTool(wanted = process.env.CC?.trim()) {
  const chosen = selectClang(wanted, NEEDS);
  const flags = chosen.version.includes("Apple clang")
    ? [...FLAGS, "-mllvm", "-hotcoldsplit-threshold=1000000"]
    : FLAGS;
  return { ...chosen, flags };
}

function compileObject(text: readonly string[], level: LlvmLevel, { compiler, flags }: LlvmObjects["tool"]) {
  const folder = mkdtempSync(join(tmpdir(), "js2-llvm-"));
  try {
    const [source, object] = [join(folder, "module.ll"), join(folder, "module.o")];
    for (const piece of text) writeFileSync(source, piece, { flag: "a" });
    run(compiler, [...flags, level, source, "-o", object]);
    return readFileSync(object);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

/** Only the functions go to clang. Always join them with the current module's data and exports. */
export function optimizeModule(binary: Uint8Array, level: LlvmLevel, objects?: LlvmObjects): Uint8Array {
  const tool = objects?.tool ?? llvmTool();
  const module = decodeModule(binary);
  const tailCalls = new TailCalls();
  const names = moduleNames(module, () => wasmMachine(tailCalls));
  const { text, cells } = moduleText(module, names, tailCalls);
  const known = objects?.read(text, level);
  const object = known ?? compileObject(text, level, tool);
  const result = joinObject(module, names, cells, object);
  if (!known) objects?.write(text, level, object);
  return result;
}
