// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9909) Compiles a package to a module of its own, and lists what its code can reach. Its code does not run here. */
import "../../playground/ts-lib-files.js";
import { compileMulti } from "../../../src/index.js";
import { type CodeReach, reachOfFiles } from "../../../src/reach/package-reach.js";
import type { Files } from "./packages.js";

export interface CompilerRequest {
  readonly id: number;
  readonly work: "reach" | "build";
  readonly files: Files;
  readonly entry: string;
}

export type CompilerAnswer = { readonly id: number } & (
  | { readonly reach: CodeReach }
  | { readonly binary: Uint8Array; readonly time: number }
  | { readonly error: string }
);

const ENDINGS = ["", ".js", ".ts", ".py"];

function reachOf(files: Files, entry: string): CodeReach {
  const target = (specifier: string): { file: string } | undefined => {
    const file = ENDINGS.map((ending) => specifier.replace(/^\.\//, "") + ending).find((name) =>
      Object.hasOwn(files, name),
    );
    return file === undefined ? undefined : { file };
  };
  const texts = Object.entries(files).map(([name, text]) => [name, { name, text, target }] as const);
  return reachOfFiles({ files: new Map(texts), entries: new Set([entry]) }, true);
}

async function buildOf(files: Files, entry: string): Promise<Uint8Array> {
  const { success, errors, binary } = await compileMulti({ ...files }, entry, {
    allowJs: true,
    target: "standalone",
    platform: "web",
    guardKeys: true,
    prefer: "quick-build",
    emitWat: false,
  });
  if (!success)
    throw new Error(errors.map(({ file, line, message }) => `${file ?? entry}:${line} ${message}`).join("\n"));
  return binary;
}

addEventListener("message", async ({ data: { id, work, files, entry } }: MessageEvent<CompilerRequest>) => {
  try {
    const started = performance.now();
    const answer = work === "reach" ? { reach: reachOf(files, entry) } : { binary: await buildOf(files, entry) };
    postMessage({ id, ...answer, time: performance.now() - started });
  } catch (error) {
    postMessage({ id, error: error instanceof Error ? error.message : String(error) });
  }
});
