// lit's OWN unit tests, run against the published packages compiled to WebAssembly.
//
// The `lit` tarball is a four-line barrel, so the suite compiles the three packages that hold lit's implementation
// (lit-html, @lit/reactive-element, lit-element), from their published tarballs (setup-lit-upstream-suite.mjs). Every
// test file of the matching monorepo tag is one program: esbuild turns its TypeScript into JavaScript and joins the
// test helpers of lit's repository to it, while the published packages stay imports, which js2 resolves.
//
// Lit's tests run in a browser. Both sides have jsdom's instead. The native oracle takes the same packages by the same
// `browser` condition. A test that fails there needs what jsdom lacks and says nothing about js2.
//
// Invoke:  pnpm run dogfood:lit-upstream-suite [-- --file=<part of a path>]

import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import * as esbuild from "esbuild";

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

async function runFile(file, { suiteRoot, implementation }) {
  const program = await joinHelpers(suiteRoot, file);
  const source = [UPSTREAM_TEST_SHIM, LIT_MOCHA_SHIM, program, UPSTREAM_TEST_EXPORTS].join("\n");
  const name = file.replace(/^packages\//, "").replace("/src/test/", "/");
  const generatedPath = join(implementation.root, "generated", name);
  const bundled = build({
    stdin: { contents: source, resolveDir: implementation.root, loader: "ts" },
    nodePaths: [implementation.nodeModules],
  });
  const page = installReactTestEnvironment();
  try {
    return await compileAndRunUpstreamModule({
      generatedPath,
      source,
      nativeSource: await bundled,
      timeoutMs: 600_000,
      workerEnv: { DOGFOOD_PAGE: "1" },
    });
  } finally {
    page.cleanup();
  }
}

export async function runHarness({ quiet = false, only = "" } = {}) {
  const log = createHarnessLogger({ quiet });
  const implementation = setupLitImplementation();
  const { root: suiteRoot, pin } = setupLitUpstreamSuite();
  const selectedFiles = pin.testFiles.filter((file) => file.includes(only));
  const runs = [];
  for (const file of selectedFiles) {
    const run = await runUpstreamFile(file, () => runFile(file, { suiteRoot, implementation }), {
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
  writeUpstreamReport(REPORT_PATH, report);
  log(`[dogfood] ${report.summary.headline}`);
  log(`[dogfood] report → ${REPORT_PATH}`);
  return report;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const only = process.argv.find((argument) => argument.startsWith("--file="))?.slice("--file=".length);
  cliUpstreamHarness((options) => runHarness({ ...options, only }));
}
