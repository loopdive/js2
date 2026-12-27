// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** js2 in a thread of its own, so that the page answers while it compiles. */
import { compileMulti, type CompileOptions, type CompileResult } from "../../../src/index.js";
import { loadLibFiles } from "../../playground/lib-loader.js";

export interface CompileRequest {
  readonly files: Readonly<Record<string, string>>;
  readonly entry: string;
  readonly options: CompileOptions;
}

export type CompileAnswer =
  | { readonly result: CompileResult; readonly milliseconds: number }
  | { readonly failure: string };

loadLibFiles();

self.addEventListener("message", async ({ data }: MessageEvent<CompileRequest>) => {
  const start = performance.now();
  let answer: CompileAnswer;
  try {
    // The host's functions stay behind: the page makes its own.
    const { importObject: _, ...result } = await compileMulti({ ...data.files }, data.entry, data.options);
    answer = { result, milliseconds: performance.now() - start };
  } catch (error) {
    answer = { failure: String(error) };
  }
  self.postMessage(answer);
});
