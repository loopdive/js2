// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9435) A benchmark program as one classic script, the form in which V8 gets it for a cold run.
import { join, posix } from "node:path";

import { build } from "esbuild";

/** The script leaves the exports of the program in this global. */
export const SCRIPT_GLOBAL = "__benchmark";

/**
 * Bundle the source graph that the compiler gets (`PreparedBenchmarkProgram`). Names and code stay as written:
 * nothing is minified, and nothing but unused modules is dropped.
 * @param {{ files: Record<string, string>, entry: string, projectResolutions?: Record<string, Record<string, string>> }} program
 * @returns {Promise<string>}
 */
export async function programScript({ files, entry, projectResolutions = {} }) {
  const inMemory = {
    name: "in-memory-program",
    setup(bundle) {
      bundle.onResolve({ filter: /.*/ }, ({ path, importer }) => {
        const target = importer
          ? (projectResolutions[importer]?.[path] ?? posix.join(posix.dirname(importer), path))
          : path;
        if (files[target] === undefined) return { errors: [{ text: `${path} is not a file of the program` }] };
        return { path: target, namespace: "program" };
      });
      bundle.onLoad({ filter: /.*/, namespace: "program" }, ({ path }) => ({
        contents: files[path],
        loader: /\.[cm]?tsx?$/.test(path) ? "ts" : path.endsWith(".json") ? "json" : "js",
      }));
    },
  };
  const { outputFiles } = await build({
    entryPoints: [entry],
    bundle: true,
    write: false,
    format: "iife",
    globalName: SCRIPT_GLOBAL,
    logLevel: "silent",
    plugins: [inMemory],
  });
  return outputFiles[0].text;
}

/** `benchmarks/page.ts` as one module that a fresh process can import. */
export async function pageModule() {
  const page = join(import.meta.dirname, "..", "page.ts");
  const { outputFiles } = await build({
    entryPoints: [page],
    bundle: true,
    write: false,
    format: "esm",
    platform: "node",
  });
  return outputFiles[0].text;
}
