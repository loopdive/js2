// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#7906) The strict Prepared entry's compiles for the test helpers, each after a yield to vitest's RPC. Free of vitest
// imports, so scripts/prepared-byte-identity.mts can load the helpers that use it.
import { compile, compileMulti } from "../../src/test262/test262-prepared-entry.js";
import { yieldToRpc } from "./yield-to-rpc.js";

export { yieldToRpc };

const afterRpc =
  <Args extends unknown[], Result>(run: (...args: Args) => Promise<Result>) =>
  async (...args: Args): Promise<Result> => {
    await yieldToRpc();
    return run(...args);
  };

/** The test helpers compile only through these, so none skips the yield. */
export const compileAfterRpc = afterRpc(compile);
export const compileMultiAfterRpc = afterRpc(compileMulti);
