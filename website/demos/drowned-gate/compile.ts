// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** How this page calls js2: a piece of the game becomes a WebAssembly module of its own, without a single import. */
import { compileMulti } from "../../../src/index.js";
import { whole } from "./kit.js";

export interface PieceError {
  /** The line in the piece, or none when the error lies elsewhere. */
  readonly line?: number;
  readonly message: string;
}
export type Compiled = { readonly binary: Uint8Array } | { readonly errors: readonly PieceError[] };

export async function compilePiece(piece: string, { isOptimized = false } = {}): Promise<Compiled> {
  const { source, lineOf } = whole(piece);
  const { success, errors, binary } = await compileMulti({ "piece.ts": source }, "piece.ts", {
    target: "standalone",
    emitWat: false,
    checkTypes: true,
    ...(isOptimized ? { optimize: true } : { prefer: "quick-build" }),
  });
  // js2 only warns about an unknown name, which would stop the running piece later. Here it counts as an error.
  if (success && errors.length === 0) return { binary };
  return { errors: errors.map(({ line, message }) => ({ line: lineOf(line), message })) };
}
