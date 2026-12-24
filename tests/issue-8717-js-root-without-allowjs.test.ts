// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8717 — TypeScript leaves a `.js` file out of the program without `allowJs`. The Prepared path then refuses the program
// by name, whether or not a module imports the file; it must neither crash nor compile without the module.
import { expect, it } from "vitest";
import { compileMulti } from "../src/test262/test262-prepared-entry.js";
import { preparedOptions } from "./helpers/prepared-node-agreement.js";

const OTHER = "export const v = 7;";
const IMPORTING = 'import { v } from "./other.js"; export function value(): number { return v; }';

const compileBeside = (entry: string, other: string, allowJs: boolean) =>
  compileMulti({ "./entry.ts": entry, "./other.js": other }, "./entry.ts", { ...preparedOptions(), allowJs });

it.each([
  ["unused", "export function value(): number { return 8; }", OTHER],
  ["unused and no JavaScript", "export function value(): number { return 8; }", "const = ;"],
  ["imported", IMPORTING, OTHER],
])("refuses a program whose .js file is %s", async (_name, entry, other) => {
  const { success, errors } = await compileBeside(entry, other, false);
  expect(success).toBe(false);
  expect(errors.map((error) => error.message)).toEqual([
    "frontend did not retain the complete supplied name/text graph",
  ]);
});

it("compiles the import with allowJs", async () => {
  const { success, binary } = await compileBeside(IMPORTING, OTHER, true);
  expect(success).toBe(true);
  const { exports } = new WebAssembly.Instance(new WebAssembly.Module(binary), {});
  (exports.__module_init as (() => void) | undefined)?.();
  expect((exports.value as () => number)()).toBe(7);
});
