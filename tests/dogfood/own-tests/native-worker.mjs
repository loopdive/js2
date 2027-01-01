// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// Runs one program of tests in Node, in a process of its own: what a package's tests change there, or never end, stays
// there. The result goes to the file named second, because tests may print.
import { readFileSync, writeFileSync } from "node:fs";

import { runNative } from "../upstream-suite-runner.mjs";
import { REGISTRY_IN_NODE } from "./registry.mjs";

const [entry, output, registry] = process.argv.slice(2);
globalThis[REGISTRY_IN_NODE] = await import(registry);
// The program is complete as it stands: an exit by a test must not look like one.
const exit = process.exit.bind(process);
process.exit = (code) => {
  throw new Error(`process.exit(${code}) in a test`);
};
let result;
try {
  result = await runNative(entry, readFileSync(entry, "utf8"));
} catch (error) {
  result = { fatal: String(error?.stack ?? error), count: 0, names: [], statuses: [], errors: [] };
}
writeFileSync(output, JSON.stringify(result));
exit(0);
