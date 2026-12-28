// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9435) A benchmark program as one classic script, the form in which V8 gets it for a cold run.
import { isBuiltin } from "node:module";
import { join, posix } from "node:path";

import { build } from "esbuild";

/** The script leaves the exports of the program in this global. */
export const SCRIPT_GLOBAL = "__benchmark";

const missing = (path) => `${path} is not a file of the program`;

function sourceLoader(path, jsonLoaders) {
  if (/\.[cm]?tsx?$/.test(path)) return "ts";
  if (path.endsWith(".json") && !jsonLoaders.includes(path)) return "json";
  return "js";
}

/** Resolve only within the program. esbuild reports a require-call only for a free require. */
function inMemoryProgram({ files, projectResolutions = {}, jsonLoaders = [] }, freeCalls) {
  return {
    name: "in-memory-program",
    setup(bundle) {
      bundle.onResolve({ filter: /.*/ }, ({ path, importer, namespace, kind }) => {
        const linked = projectResolutions[importer]?.[path];
        const target = namespace === "program" ? (linked ?? posix.join(posix.dirname(importer), path)) : path;
        if (files[target] !== undefined) return { path: target, namespace: "program" };
        if (kind === "require-call" && linked === undefined && /\.m?js$/.test(importer) && isBuiltin(path)) {
          freeCalls.set(importer, path);
          return { path, external: true };
        }
        return { errors: [{ text: missing(path) }] };
      });
      bundle.onLoad({ filter: /.*/, namespace: "program" }, ({ path }) => ({
        contents: files[path],
        loader: sourceLoader(path, jsonLoaders),
      }));
    },
  };
}

// esbuild splits require(test ? a : b) into two calls. Evaluating test before
// looking up the callee can run effects even when the lookup must throw.
async function splitsRequire(file, text) {
  const { default: ts } = await import("typescript");
  function visit(node) {
    if (ts.isCallExpression(node) && node.arguments.length === 1) {
      const callee = ts.skipParentheses(node.expression);
      if (
        ts.isIdentifier(callee) &&
        callee.text === "require" &&
        ts.isConditionalExpression(ts.skipParentheses(node.arguments[0]))
      )
        return true;
    }
    return ts.forEachChild(node, visit);
  }
  return visit(ts.createSourceFile(file, text, ts.ScriptTarget.Latest));
}

/**
 * Bundle the source graph that the compiler gets (`PreparedBenchmarkProgram`). Names and code stay as written:
 * nothing is minified, and nothing but unused modules is dropped.
 * @param {{ files: Record<string, string>, entry: string, projectResolutions?: Record<string, Record<string, string>>, jsonLoaders?: string[] }} program
 * @returns {Promise<string>}
 */
export async function programScript(program) {
  const freeCalls = new Map();
  const options = { bundle: true, write: false, logLevel: "silent", plugins: [inMemoryProgram(program, freeCalls)] };
  const entry = JSON.stringify(program.entry);
  const classic = await build({ ...options, entryPoints: [program.entry], format: "iife", globalName: SCRIPT_GLOBAL });
  if (!freeCalls.size) return classic.outputFiles[0].text;

  // (#10114) An IIFE from esbuild replaces an external require with a function, changing typeof and the error on
  // invocation. Its CJS output leaves the name free. Import the entry into a script without a CommonJS wrapper.
  const { outputFiles, metafile } = await build({
    ...options,
    stdin: { contents: `import * as api from ${entry}; globalThis.${SCRIPT_GLOBAL} = api;` },
    format: "cjs",
    metafile: true,
  });
  for (const [file, path] of freeCalls) {
    if (metafile.inputs[`program:${file}`]?.format !== "esm" || (await splitsRequire(file, program.files[file])))
      throw new Error(missing(path));
  }
  return `(() => {\n${outputFiles[0].text}\n})();`;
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
