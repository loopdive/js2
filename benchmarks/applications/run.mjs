import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { report, runScenario, validate } from "./report.mjs";
import { scenarios, setup } from "./setup.mjs";

const { values } = parseArgs({
  options: {
    only: { type: "string" },
    verify: { type: "boolean", default: false },
    seed: { type: "string", default: "42" },
    output: { type: "string", default: ".tmp/app-benchmarks" },
    suite: { type: "string", default: "all" },
  },
});
const seed = Number(values.seed);
if (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff) throw new Error("Use a uint32 seed");
if (!["p0", "all"].includes(values.suite)) throw new Error("Use --suite p0 or all");
const suite = Object.keys(scenarios).filter((name) => values.suite === "all" || name !== "react-ssr");
const names = values.only?.split(",") ?? suite;
if (new Set(names).size !== names.length || names.some((name) => !suite.includes(name)))
  throw new Error("Choose once from " + suite.join(", "));
const output = resolve(values.output);
mkdirSync(output, { recursive: true });
const dir = mkdtempSync(join(output, "work-"));
try {
  const versions = await setup(dir, names);
  const rows = names.flatMap((name) => runScenario(dir, name, seed, values.verify));
  const result = report(names, versions, seed, values.verify, rows);
  validate(result, names);
  writeFileSync(join(output, "applications.json"), JSON.stringify(result, null, 2) + "\n");
  console.table(rows.map(({ name, target, status, passed, error }) => ({ name, target, status, passed, error })));
  console.log(join(output, "applications.json"));
  if (rows.some((row) => row.status !== "verified")) process.exitCode = 1;
} finally {
  rmSync(dir, { recursive: true, force: true });
}
