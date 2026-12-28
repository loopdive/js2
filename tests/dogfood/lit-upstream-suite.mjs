// lit's OWN unit tests, run against the published packages compiled to WebAssembly.
//
// The `lit` tarball is a four-line barrel, so the suite compiles the three packages that hold lit's implementation
// (lit-html, @lit/reactive-element, lit-element), from their published tarballs (setup-lit-upstream-suite.mjs). Every
// test file of the matching monorepo tag is one program: esbuild turns its TypeScript into JavaScript and joins the
// test helpers from lit's repository. In production js2 resolves the published package imports. For warning tests
// both engines take the same development bundle. The inference fixture goes through TypeScript separately.
//
// Lit's tests run in a browser. Both sides have jsdom's instead. The native oracle takes the same packages by the same
// `browser` condition. A test that fails there needs what jsdom lacks and says nothing about js2.
//
// Invoke:  pnpm run dogfood:lit-upstream-suite [-- --file=<part of a path>]

import { copyFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import * as esbuild from "esbuild";
import ts from "typescript";

import { LIT_MOCHA_SHIM } from "./lit-upstream-shim.mjs";
import { installReactTestEnvironment } from "./react-test-environment.mjs";
import { setupLitImplementation, setupLitUpstreamSuite } from "./setup-lit-upstream-suite.mjs";
import {
  UPSTREAM_TEST_EXPORTS,
  UPSTREAM_TEST_SHIM,
  cliUpstreamHarness,
  compileAndRunUpstreamModule,
  createHarnessLogger,
  runUpstreamFile,
  summarizeUpstreamRuns,
  writeUpstreamReport,
} from "./upstream-suite-runner.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPORT_PATH = join(HERE, "report", "lit-upstream-suite.json");
const PUBLISHED = /^(?:lit-html|lit-element|@lit\/reactive-element)(?:\/|$)/;

const build = async (options) =>
  (
    await esbuild.build({
      bundle: true,
      write: false,
      format: "esm",
      target: "es2022",
      conditions: ["browser"],
      logLevel: "silent",
      ...options,
    })
  ).outputFiles[0].text;

/** The test file with the helpers it imports from lit's repository. */
function joinHelpers(suiteRoot, file) {
  const helpers = {
    name: "lit-helpers",
    setup({ onResolve }) {
      onResolve({ filter: PUBLISHED }, ({ path }) => ({ path, external: true }));
      onResolve({ filter: /^chai$/ }, () => ({ path: "chai", namespace: "shim" }));
      onResolve({ filter: /^@lit-labs\/testing$/ }, () => ({
        path: join(suiteRoot, "packages/labs/testing/src/index.ts"),
      }));
    },
  };
  // `assert` and its kind are declared by the shim in front of the program.
  const chai = {
    name: "chai",
    setup({ onLoad }) {
      onLoad({ filter: /.*/, namespace: "shim" }, () => ({
        contents: "const shim = assert; export { shim as assert };",
        loader: "js",
      }));
    },
  };
  return build({
    entryPoints: [join(suiteRoot, file)],
    plugins: [helpers, chai],
    // Lit's two decorator trees hold the two kinds of decorators.
    tsconfigRaw: {
      compilerOptions: {
        experimentalDecorators: !file.includes("decorators-modern"),
        useDefineForClassFields: file.includes("decorators-modern"),
      },
    },
  });
}

// The inference fixture contains only TypeScript assertions. Resolve its
// unchanged source against the installed tarballs, including the exports
// map for declarations. No runtime test or Wasm score is created.
export function checkLitTypes(file, suiteRoot, implementation) {
  const entry = join(implementation.root, "type-tests", file);
  mkdirSync(dirname(entry), { recursive: true });
  copyFileSync(join(suiteRoot, file), entry);
  const program = ts.createProgram([entry], {
    strict: true,
    noEmit: true,
    skipLibCheck: false,
    types: [],
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    customConditions: ["browser"],
  });
  const errors = ts.getPreEmitDiagnostics(program);
  if (errors.length) throw new Error(ts.formatDiagnostics(errors, ts.createCompilerHost(program.getCompilerOptions())));
  return { file, compiler: ts.version };
}

// Every Wasm worker has a fresh global. Native files must also start
// without the warnings or version registrations of previous imports.
const litGlobals = ["litIssuedWarnings", "litHtmlVersions", "litElementVersions", "reactiveElementVersions"];

async function runFile(file, { suiteRoot, implementation, development }) {
  const program = await joinHelpers(suiteRoot, file);
  const withHarness = (body) => [UPSTREAM_TEST_SHIM, LIT_MOCHA_SHIM, body, UPSTREAM_TEST_EXPORTS].join("\n");
  const name = file.replace(/^packages\//, "").replace("/src/test/", "/");
  const generatedPath = join(implementation.root, "generated", name);
  // Warning tests register nothing in production. For these files only,
  // resolve the actual development exports once for both engines. Normal
  // tests keep their direct package imports on the compiler side.
  const source = withHarness(program);
  const bundled = await build({
    stdin: { contents: development ? program : source, resolveDir: implementation.root, loader: "ts" },
    nodePaths: [implementation.nodeModules],
    conditions: development ? ["browser", "development"] : ["browser"],
  });
  const nativeSource = development ? withHarness(bundled) : bundled;
  const previous = litGlobals.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]);
  const page = installReactTestEnvironment();
  try {
    for (const key of litGlobals) delete globalThis[key];
    return await compileAndRunUpstreamModule({
      generatedPath,
      source: development ? nativeSource : source,
      nativeSource,
      timeoutMs: 600_000,
      workerEnv: { DOGFOOD_PAGE: "1" },
    });
  } finally {
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
    page.cleanup();
  }
}

export async function runHarness({ quiet = false, only = "" } = {}) {
  const log = createHarnessLogger({ quiet });
  const implementation = setupLitImplementation();
  const { root: suiteRoot, pin } = setupLitUpstreamSuite();
  const selectedFiles = pin.testFiles.filter((file) => file.includes(only));
  const runs = [];
  const typeChecks = [];
  const developmentFiles = [];
  for (const file of selectedFiles) {
    if (pin.typeTestFiles.includes(file)) {
      typeChecks.push(checkLitTypes(file, suiteRoot, implementation));
      log(`[dogfood] ${file}: strict TypeScript check passed`);
      continue;
    }
    const development = pin.developmentFiles.includes(file);
    if (development) developmentFiles.push(file);
    const run = await runUpstreamFile(file, () => runFile(file, { suiteRoot, implementation, development }), {
      timeoutMs: 1_300_000,
    });
    runs.push(run);
    const { native, wasm } = run.result;
    log(
      `[dogfood] ${file}: ${native.statuses.filter(Boolean).length}/${native.count} native; ` +
        `${wasm?.statuses.filter(Boolean).length ?? 0}/${native.count} Wasm`,
    );
  }
  const report = summarizeUpstreamRuns({ name: pin.tag, pin, testFiles: pin.testFiles, selectedFiles, runs });
  report.upstreamSuite.developmentFiles = developmentFiles;
  report.upstreamSuite.typeChecks = typeChecks;
  report.summary.typeCheckedFiles = typeChecks.length;
  if (typeChecks.length && !runs.length) {
    report.summary.headline = "Strict TypeScript checks passed. No runtime cases selected.";
  } else if (report.results.scored === 0) {
    report.summary.headline =
      "No runtime cases scored. Native failures: " +
      report.extraction.nativeFailed +
      ". Files without results: " +
      report.extraction.filesWithoutResult +
      ".";
  }
  writeUpstreamReport(REPORT_PATH, report);
  log(`[dogfood] ${report.summary.headline}`);
  log(`[dogfood] report → ${REPORT_PATH}`);
  return report;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const only = process.argv.find((argument) => argument.startsWith("--file="))?.slice("--file=".length);
  cliUpstreamHarness((options) => runHarness({ ...options, only }));
}
