// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Compiles away from the page, which stays quick and can end an endless loop: the code snippets of the website, which
 * also run here (#10042), incremental editor builds and optimized size measurements share this worker script.
 */
import type { CompileError } from "../../src/index.js";
import { applyChanges, type BuildDelta } from "./live-build.js";
import type { OptimizedSize, SizeRequest } from "./optimized-build.js";
import type { LinkedProgram } from "./program-link.js";
import type { StandaloneInstance } from "./standalone-embedder.js";

export type CompilerRequest =
  | { readonly kind: "build"; readonly delta: BuildDelta }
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
  const { compileProgram } = await import("./compile-program.js");
  const { instantiateStandalone, mainAnswer } = await import("./standalone-embedder.js");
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

let files: LinkedProgram = {};

async function rebuild(delta: BuildDelta): Promise<void> {
  files = applyChanges(delta, files);
  const { compileProgram } = await import("./compile-program.js");
  const result = await compileProgram(files, delta.entry, {
    ...delta.options,
    deferTopLevelInit: true,
    libraryLink: "static",
  });
  // importObject is a lazy getter for host functions. Only the page can supply these.
  const entries = Object.keys(result)
    .filter((key) => key !== "importObject")
    .map((key) => [key, result[key as keyof typeof result]]);
  self.postMessage({ result: Object.fromEntries(entries) });
}

// Install the listener before importing the compiler. In development its bundle uses top-level await,
// and a worker can otherwise drop its first message while loading it.
self.addEventListener("message", async ({ data }: MessageEvent<CompilerRequest>) => {
  try {
    if (data.kind === "build") await rebuild(data.delta);
    else if (data.kind === "run") await run(data.files);
    else {
      const { optimizedSize } = await import("./optimized-build.js");
      self.postMessage(await optimizedSize(data.program));
    }
  } catch (error) {
    if (data.kind === "build") self.postMessage({ error: String(error) });
    else if (data.kind === "run") send({ kind: "error", text: String(error) });
    else self.postMessage(undefined satisfies SizeMessage);
  }
});
