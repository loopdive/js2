// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { resolveLayout } from "../../src/emit/resolve-layout.js";
import type { FuncHandle, WasmModule } from "../../src/ir/types.js";

/** The place of a function in the index space of the module as it is now. */
export const absoluteFuncIndex = (module: WasmModule, handle: FuncHandle): number => resolveLayout(module).func(handle);
