// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9375) Keep the CLI's registration independent of the source producer and its compiler dependencies.
import type { IrFunction } from "../core/nodes.js";
import { sameBytes } from "../function-objects/function-stage.js";

export let watchedProgram: { readonly key: Uint8Array; readonly numeric: WeakSet<IrFunction> } | undefined;

/** The CLI includes options, entry, file names and all resolved edges. The producer checks the source texts. */
export function watchProgramGraph(key: Uint8Array | undefined) {
  if (!key) watchedProgram = undefined;
  else if (!sameBytes(key, watchedProgram?.key)) watchedProgram = { key, numeric: new WeakSet() };
}
