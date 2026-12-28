// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Compiles pieces of the game in the browser while the game goes on. */
import { compilePiece } from "./compile.js";

addEventListener("message", async ({ data: { id, piece } }: MessageEvent<{ id: number; piece: string }>) => {
  const started = performance.now();
  try {
    postMessage({ id, answer: { ...(await compilePiece(piece)), time: performance.now() - started } });
  } catch (error) {
    postMessage({ id, answer: { error: error instanceof Error ? error.message : String(error) } });
  }
});
