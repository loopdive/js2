// ESLint npm-compat workload (#1400 follow-up).
//
// The package-entry harness measures whether lib/api.js compiles and validates.
// This companion harness adds one consumed Linter.verify workload without
// turning a valid Wasm module into a correctness claim. Both sides return the
// diagnostic count for the same source/configuration, and the native side is
// evaluated at run time from the verified installed ESLint package.

import { fileURLToPath, pathToFileURL } from "node:url";

import { createNpmWorkloadHarness, isCli, runWorkloadHarnessCli } from "./npm-workload-harness.mjs";
import { PACKAGE_ENTRY_LIMITS } from "./package-entry-harness.mjs";
import { setupEslint } from "./setup-eslint.mjs";

const REPOSITORY_ROOT = new URL("../..", import.meta.url);
const DRIVER_PATH = new URL(".tmp/eslint-dogfood-workload.mjs", REPOSITORY_ROOT);
const SOURCE = "var x = 1";
const CONFIG = { rules: { semi: ["error", "always"] } };

// ESLint exports the same Linter from its universal entry without the
// filesystem config loader. The separate package-entry probe still uses lib/api.js.
const DRIVER_SOURCE = `
import { Linter } from "eslint/universal";

export function runCase() {
  const linter = new Linter();
  const messages = linter.verify(${JSON.stringify(SOURCE)}, ${JSON.stringify(CONFIG)});
  // A single parser error would have the same count as the expected report.
  if (messages.length === 1 && (messages[0].ruleId !== "semi" || messages[0].messageId !== "missingSemi")) {
    throw new Error("Expected the semi rule to report a missing semicolon");
  }
  return messages.length;
}
`;

async function nativeOracle(setup) {
  // Use the same installed package path that setup-eslint validated, rather
  // than resolving a second copy from this harness's own module location.
  const eslint = await import(pathToFileURL(setup.entryModulePath).href);
  const linter = new eslint.Linter();
  const messages = linter.verify(SOURCE, CONFIG);
  if (messages.length !== 1 || messages[0].ruleId !== "semi" || messages[0].messageId !== "missingSemi") {
    throw new Error("Native Linter.verify did not report the expected missing semicolon");
  }
  return messages.length;
}

export const runHarness = createNpmWorkloadHarness({
  name: "eslint",
  issue: 1400,
  reportName: "eslint-workload",
  setup: () => setupEslint(),
  driverPath: () => fileURLToPath(DRIVER_PATH),
  driverSource: DRIVER_SOURCE,
  oracle: nativeOracle,
  // Linter and its rules still pull in hundreds of modules.
  observeFunctions: true,
  nodeArgs: PACKAGE_ENTRY_LIMITS.nodeArgs,
  timeoutMs: Number(process.env.DOGFOOD_ESLINT_WORKLOAD_TIMEOUT_MS ?? PACKAGE_ENTRY_LIMITS.timeoutMs),
});

if (isCli(import.meta.url, process.argv[1])) runWorkloadHarnessCli(runHarness);
