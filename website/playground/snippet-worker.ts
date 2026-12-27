// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10042) Compiles and runs the code snippets of the website, away from the page, which can end an endless loop. */
import type { CompileError } from "../../src/index.js";
import { compileProgram } from "./compile-program.js";
import type { LinkedProgram } from "./program-link.js";
import { instantiateStandalone, mainAnswer, type StandaloneInstance } from "./standalone-embedder.js";
import "./ts-lib-files.js";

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

self.addEventListener("message", ({ data }: MessageEvent<LinkedProgram>) => {
  run(data).catch((error: unknown) => send({ kind: "error", text: String(error) }));
});
