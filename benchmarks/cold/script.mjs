// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9435) A benchmark program as one classic script, the form in which V8 gets it for a cold run.
import { isBuiltin } from "node:module";
import { join, posix } from "node:path";

import { build } from "esbuild";

/** The script leaves the exports of the program in this global. */
export const SCRIPT_GLOBAL = "__benchmark";

const missing = (path) => `${path} is not a file of the program`;
const relativeFile = (importer, path) => posix.join(posix.dirname(importer), path);

async function parseSource(file, text) {
  const { default: ts } = await import("typescript");
  return { ts, source: ts.createSourceFile(file, text, ts.ScriptTarget.Latest) };
}

// (#10406) Aborts.name emits a top-level function returning a reserved import.
// An external import would return a Promise even when the caller must fail immediately.
const ABORT_PREFIX = "__cjs_unsupported_";
const mayAbort = (text) => text.includes(`function ${ABORT_PREFIX}`);

// An injected module runs before the first dependency can replace Error. Its
// export must neither capture a free user name nor collide with a local one.
function errorBinding({ files, entry }) {
  const sources = Object.values(files);
  if (!sources.some(mayAbort)) return;
  // Both spellings of a Unicode escape can name an ASCII identifier character.
  // Decode only for the collision check, never in the code passed to esbuild.
  const names = sources.map((text) =>
    text.replace(/\\u(?:00([0-7][\da-f])|\{0*([0-7][\da-f])\})/gi, (_, plain, braced) =>
      String.fromCharCode(Number.parseInt(plain ?? braced, 16)),
    ),
  );
  let name = "__js2_cold_Error";
  while (entry === name || Object.hasOwn(files, name) || names.some((text) => text.includes(name))) name += "_";
  return name;
}

function abortReturn(ts, fn) {
  if (!ts.isFunctionDeclaration(fn) || !fn.name?.text.startsWith(ABORT_PREFIX)) return;
  if (fn.modifiers || fn.asteriskToken || fn.parameters.length || fn.body?.statements.length !== 1) return;
  const [statement] = fn.body.statements;
  const call = ts.isReturnStatement(statement) && statement.expression;
  if (!call || !ts.isCallExpression(call) || call.expression.kind !== ts.SyntaxKind.ImportKeyword) return;
  if (call.arguments.length === 1 && ts.isStringLiteral(call.arguments[0]))
    return { statement, specifier: call.arguments[0].text };
}

async function coldSource(file, text, hasEdge, errorName) {
  const { unsupportedUse } = await import("../../src/shared/contracts/unsupported-call.ts");
  const { ts, source } = await parseSource(file, text);
  let edited = "";
  let start = 0;
  for (const fn of source.statements) {
    const marker = abortReturn(ts, fn);
    if (!marker) continue;
    const { statement, specifier } = marker;
    const what = unsupportedUse(specifier);
    if (what === undefined || hasEdge(specifier)) continue;
    // freshName appends underscores when the original module already uses the name.
    const base = ABORT_PREFIX + what.replace(/\W+/g, "_");
    if (!fn.name.text.startsWith(base) || /[^_]/.test(fn.name.text.slice(base.length))) continue;
    const at = statement.getStart(source);
    const { line, character } = source.getLineAndCharacterOfPosition(at);
    const path = posix.resolve("/", file).slice(1);
    const message = `Not supported by js2: ${what} (${path}:${line + 1}:${character + 1})`;
    edited += text.slice(start, at) + `throw new ${errorName}(${JSON.stringify(message)});`;
    start = statement.end;
  }
  return edited + text.slice(start);
}

function sourceLoader(path, jsonLoaders) {
  if (/\.[cm]?tsx?$/.test(path)) return "ts";
  if (path.endsWith(".json") && !jsonLoaders.includes(path)) return "json";
  return "js";
}

/** Resolve only within the program. esbuild reports a require-call only for a free require. */
function inMemoryProgram({ files, projectResolutions = {}, jsonLoaders = [] }, freeCalls, errorName) {
  return {
    name: "in-memory-program",
    setup(bundle) {
      bundle.onLoad({ filter: /.*/, namespace: "cold-error" }, () => ({
        contents: `export const ${errorName} = Error;`,
      }));
      bundle.onResolve({ filter: /.*/ }, ({ path, importer, namespace, kind }) => {
        if (kind === "entry-point" && path === errorName) return { path, namespace: "cold-error" };
        const linked = projectResolutions[importer]?.[path];
        const target = namespace === "program" ? (linked ?? relativeFile(importer, path)) : path;
        if (files[target] !== undefined) return { path: target, namespace: "program" };
        if (kind === "require-call" && linked === undefined && /\.m?js$/.test(importer) && isBuiltin(path)) {
          freeCalls.set(importer, path);
          return { path, external: true };
        }
        return { errors: [{ text: missing(path) }] };
      });
      bundle.onLoad({ filter: /.*/, namespace: "program" }, async ({ path }) => {
        const loader = sourceLoader(path, jsonLoaders);
        const hasEdge = (name) =>
          projectResolutions[path]?.[name] !== undefined || files[relativeFile(path, name)] !== undefined;
        const text = files[path];
        const contents =
          errorName && loader !== "json" && mayAbort(text) ? await coldSource(path, text, hasEdge, errorName) : text;
        return { loader, contents };
      });
    },
  };
}

// esbuild splits require(test ? a : b) into two calls. Evaluating test before
// looking up the callee can run effects even when the lookup must throw.
async function splitsRequire(file, text) {
  const { ts, source } = await parseSource(file, text);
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
  return visit(source);
}

/**
 * Bundle the compiler's source graph (`PreparedBenchmarkProgram`) without minifying it.
 * The loader translates generated abort markers into throws for the classic script.
 * @param {{ files: Record<string, string>, entry: string, projectResolutions?: Record<string, Record<string, string>>, jsonLoaders?: string[] }} program
 * @returns {Promise<string>}
 */
export async function programScript(program) {
  const freeCalls = new Map();
  const errorName = errorBinding(program);
  const options = {
    bundle: true,
    write: false,
    logLevel: "silent",
    inject: errorName ? [errorName] : [],
    plugins: [inMemoryProgram(program, freeCalls, errorName)],
  };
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

/**
 * (#11082) The size of a program as JavaScript, as a website would ship it: one minified module. The script of a cold run is
 * larger, by what esbuild adds to reach its exports.
 * @param {Parameters<typeof programScript>[0]} program
 * @param {"esm" | "cjs"} format "cjs" for code that only runs in sloppy mode
 */
export async function scriptBytes(program, format = "esm") {
  const errorName = errorBinding(program);
  const { outputFiles } = await build({
    entryPoints: [program.entry],
    bundle: true,
    write: false,
    // Not `minifySyntax`: it saves some percent, and takes minutes for the largest program of Octane.
    minifyWhitespace: true,
    minifyIdentifiers: true,
    format,
    legalComments: "none",
    logLevel: "silent",
    inject: errorName ? [errorName] : [],
    plugins: [inMemoryProgram(program, new Map(), errorName)],
  });
  return outputFiles[0].contents.length;
}

/** {@link scriptBytes} of a program in one file. */
export const sourceBytes = (source, format) =>
  scriptBytes({ files: { "program.js": source }, entry: "program.js" }, format);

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
