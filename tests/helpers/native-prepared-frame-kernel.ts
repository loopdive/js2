// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import type { Instr, ValType } from "../../src/wasm/model/instructions.js";

/** A synthetic frame: the entry parameters, the fields between the fixed prefix and the result, and its callees. */
export interface SyntheticFrameLayout {
  readonly params: readonly ValType[];
  readonly fields: readonly { readonly name: string; readonly type: ValType; readonly mutable: boolean }[];
  readonly callees: Readonly<
    Record<
      string,
      { readonly params: readonly ValType[]; readonly results: readonly ValType[]; readonly body: Instr[] }
    >
  >;
}
