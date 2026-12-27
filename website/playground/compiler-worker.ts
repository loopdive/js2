// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Compiles away from the page, which stays quick and can end an endless loop: the code snippets of the website, which
 * also run here (#10042), and the optimized build whose size the playground shows. One worker for both, because each
 * worker's script holds a compiler of its own.
 */
import type { CompileError } from "../../src/index.js";
import { compileProgram } from "./compile-program.js";
import { optimizedSize, type OptimizedSize, type SizeRequest } from "./optimized-build.js";
import type { LinkedProgram } from "./program-link.js";
import { instantiateStandalone, mainAnswer, type StandaloneInstance } from "./standalone-embedder.js";
import "./ts-lib-files.js";

export type CompilerRequest =
  | { readonly kind: "run"; readonly files: LinkedProgram }
  | { readonly kind: "measure"; readonly program: SizeRequest };

/** `undefined` for a program without an optimized build. */
export type SizeMessage = OptimizedSize | undefined;

export type SnippetMessage =
  | { readonly kind: "compiling" | "running" }
  | { readonly kind: "line"; readonly text: string }
  | { readonly kind: "done"; readonly compileTime: number }
  | { readonly kind: "error"; readonly text: string };

const send = (message: SnippetMessage): void => self.postMessage(message);

let previous: StandaloneInstance | undefined;

async function run(files: LinkedProgram): Promise<void> {
  send({ kind: "compiling" });
  previous?.stop();
  previous = undefined;
  const started = performance.now();
  // The options of the playground, so that both answer alike.
  const result = await compileProgram(files, Object.keys(files)[0]!, { target: "standalone", deferTopLevelInit: true });
  if (!result.success) {
    const errors = result.errors.filter(({ severity }) => severity === "error");
    const place = ({ file, line }: CompileError): string =>
      file && Object.keys(files).length > 1 ? `${file}, line ${line}` : `Line ${line}`;
    const text = errors.map((error) => `${place(error)}: ${error.message}`).join("\n");
    return send({ kind: "error", text });
  }
  const compileTime = performance.now() - started;
  send({ kind: "running" });
  const onStdout = (text: string): void => send({ kind: "line", text });
  previous = await instantiateStandalone(result, { dateNow: () => Date.now(), onStdout });
  const answer = result.hasMain ? await mainAnswer(previous) : undefined;
  if (answer !== undefined) onStdout(answer);
  send({ kind: "done", compileTime });
}

self.addEventListener("message", ({ data }: MessageEvent<CompilerRequest>) => {
  if (data.kind === "run") run(data.files).catch((error: unknown) => send({ kind: "error", text: String(error) }));
  else {
    optimizedSize(data.program).then(
      (size) => self.postMessage(size satisfies SizeMessage),
      () => self.postMessage(undefined satisfies SizeMessage),
    );
  }
});
