// ESLint's published entry (#1400): acquired from the committed tarball, compiled and validated.

import { pathToFileURL } from "node:url";

import { createPackageEntryHarness, runPackageEntryHarnessCli } from "./package-entry-harness.mjs";
import { setupEslint } from "./setup-eslint.mjs";

export const runHarness = createPackageEntryHarness({
  name: "eslint",
  setup: setupEslint,
  issue: 1400,
});

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  runPackageEntryHarnessCli(runHarness);
}
