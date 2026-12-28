// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Script } from "node:vm";
import { expect, it } from "vitest";

import { programScript, SCRIPT_GLOBAL } from "../benchmarks/cold/script.mjs";
import { resolvedDriverProgram } from "../scripts/lib/npm-compat-driver-program.mjs";
import { NPM_COMPAT_PERF_BENCHMARK_EXPORT as entry } from "./dogfood/npm-compat-perf-specs.mjs";

async function load(program: Parameters<typeof programScript>[0]) {
  const script = await programScript(program);
  const globals: Record<string, any> = {};
  new Script(script).runInNewContext(globals);
  return globals[SCRIPT_GLOBAL];
}

it("shares JSON across import and require and defers invalid JSON until the require runs", async () => {
  const root = mkdtempSync(join(tmpdir(), "js2-cold-json-"));
  try {
    const driver = `import data from "./data.json";
      import read from "./read.cjs";
      export function ${entry}(bad) { return read(bad) === data ? data.value : 0; }`;
    writeFileSync(
      join(root, "read.cjs"),
      `module.exports = bad => bad ? require("./bad.json") : require("./data.json");`,
    );
    writeFileSync(join(root, "data.json"), '{"value":42}');
    writeFileSync(join(root, "bad.json"), '{"value":}');
    const program = await resolvedDriverProgram(root, "standalone-static", driver);
    const api = await load(program);
    expect(api[entry](0)).toBe(42);
    expect(() => api[entry](1)).toThrow(expect.objectContaining({ name: "SyntaxError" }));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

function rawJson(text: string) {
  return load({
    entry: "entry.js",
    files: { "entry.js": 'import data from "./data.json"; export const value = data.value;', "data.json": text },
  });
}

it("still loads raw JSON as data", async () => {
  expect((await rawJson('{"value":"let __cjs_value;"}')).value).toBe("let __cjs_value;");
});

it("rejects JavaScript under a raw JSON name even if it looks like a loader", async () => {
  await expect(rawJson("let __cjs_value; export default {value: 42};")).rejects.toThrow(/Unexpected "let" in JSON/);
});
