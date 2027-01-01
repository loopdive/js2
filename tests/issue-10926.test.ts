// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { afterAll, expect, it } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compileProject } from "../src/index.js";

const root = mkdtempSync(join(tmpdir(), "js2-10926-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

it.each([
  ["node", "a,b,default,module.exports"],
  ["web", "a,b,default"],
] as const)("names what `import * as` holds of a CommonJS file for %s", async (platform, names) => {
  writeFileSync(join(root, "c.cjs"), "exports.a = 1; exports.b = 2;");
  const entry = join(root, "main.ts");
  writeFileSync(
    entry,
    `import * as ns from "./c.cjs";
const names = Object.keys(ns).sort().join();
const marked = (ns as any)["module.exports"];
export const count = (): number => names.length;
export const unit = (at: number): number => names.charCodeAt(at);
export const isWhole = (): number => (marked === undefined || marked === ns.default ? 1 : 0);`,
  );
  const result = await compileProject(entry, { target: "standalone", platform, allowJs: true, ir: true });
  expect(result.errors.filter(({ severity }) => severity === "error")).toEqual([]);
  const { instance } = await WebAssembly.instantiate(result.binary, {});
  const { count, unit, isWhole } = instance.exports as Record<string, (at?: number) => number>;
  expect(String.fromCharCode(...Array.from({ length: count!() }, (_, at) => unit!(at)))).toBe(names);
  expect(isWhole!()).toBe(1);
});
