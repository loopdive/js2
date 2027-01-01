// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { summary } from "./dogfood/cpython/report.mjs";
import { linesOf } from "./helpers/python-interpreter.js";

it("preserves the default cache policy and honors later bytecode writes", async () => {
  const script = readFileSync(new URL("./dogfood/cpython/bytecode.py", import.meta.url), "utf8");
  expect(await linesOf(script)).toEqual(["bytecode False"]);
}, 60_000);

it.each([true, false])("reports the guest bytecode setting %s even on a skipped module", (writeBytecode) => {
  const module = "test.test_example";
  const result = summary({ available: 492, names: [module], writeBytecode }, [{ module, status: "module-skip" }]);
  expect(result).toMatchObject({ writeBytecode, selectedPassed: false, fullSuitePassed: false });
});

it.each(["", "2", "yes"])("rejects JS2_PYTHON_WRITE_BYTECODE=%j before starting the build", (value) => {
  const result = spawnSync("bash", ["scripts/cpython-interpreter/build.sh", "/dev/null/guest"], {
    encoding: "utf8",
    env: { ...process.env, JS2_PYTHON_WRITE_BYTECODE: value },
  });
  expect(result.stderr).toContain("JS2_PYTHON_WRITE_BYTECODE must be 0 or 1");
  expect(result.status).toBe(2);
});
