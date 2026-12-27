// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Compiles the hot code of a Python session (`frontend/python/interactive/`). */
import { emitBinary } from "../emit/binary.js";
import type { Compile } from "../frontend/python/interactive/compiled/unit.js";
import { connectHosts, openModule } from "../runtime/platform/host-functions.js";
import { compileSourceProgram } from "./source-program.js";

export const compileSessionCode: Compile = (input, hosts) => {
  const module = openModule(compileSourceProgram(input, "<compiled>", "wasmgc"));
  connectHosts(module, hosts);
  return emitBinary(module);
};
