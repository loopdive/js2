// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { testData } from "../scripts/cpython-testdata.mjs";

it("refuses other inputs before unpacking them", () => {
  expect(() => testData("package.json")).toThrow("archive SHA-256");
});

const archive = process.env.PYTHON_TESTDATA;
it.runIf(archive)("installs exactly the pinned 24 inputs and leaves conflicting directories alone", () => {
  const dir = mkdtempSync(join(tmpdir(), "cpython-cache-"));
  const install = () =>
    spawnSync(process.execPath, ["scripts/cpython-testdata.mjs", archive!, dir], { encoding: "utf8" });
  try {
    const last = join(dir, "NormalizationTest.txt");
    writeFileSync(last, "local");
    expect(install().stderr).toContain("Conflicting CPython test input");
    expect(readdirSync(dir)).toEqual(["NormalizationTest.txt"]);
    expect(readFileSync(last, "utf8")).toBe("local");
    rmSync(last);
    expect(install().status).toBe(0);
    expect(install().stdout).toContain("New CPython test inputs: 0");
    const files = readdirSync(dir).sort();
    expect(files).toHaveLength(24);
    const sums = files.map((name) => {
      const digest = createHash("sha256")
        .update(readFileSync(join(dir, name)))
        .digest("hex");
      return `${digest}  ${name}\n`;
    });
    expect(createHash("sha256").update(sums.join("")).digest("hex")).toBe(
      "6d653bc9c1d13cadceb7776c20ff27adfbfa0b5c15c0b89a4660c3675ba4611a",
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
