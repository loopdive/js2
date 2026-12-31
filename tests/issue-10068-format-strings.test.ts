// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10068) The first of several arguments of the console is a format string wherever its text comes from. */
import { format } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { compile } from "../src/index.js";
import { printedText } from "../src/shared/contracts/native-output.js";
import { preparedValidationEnabled, setPreparedValidation } from "../src/shared/contracts/prepared-validation.js";

async function printed(source: string, fileName = "input.js"): Promise<string> {
  const { binary, errors } = await compile(source, { ir: true, fileName });
  expect(errors).toEqual([]);
  const { instance } = await WebAssembly.instantiate(binary as BufferSource, {});
  return printedText(instance.exports as Parameters<typeof printedText>[0]);
}

const printedByNode = (source: string): string => {
  const lines: string[] = [];
  new Function("console", source)({ log: (...args: unknown[]) => lines.push(`${format(...args)}\n`) });
  return lines.join("");
};

const checksItself = preparedValidationEnabled();
beforeAll(() => setPreparedValidation(false));
afterAll(() => setPreparedValidation(checksItself));

describe("#10068 a format string of the console", { timeout: 120_000 }, () => {
  // One program for each way a text gets there: a second way would hide that the first is not found.
  it.each([
    `console.log("%s is %d, %i%%", "a", 1.5, 2.5); console.log("%s %d", 3n, 4n); console.log(42n, -1n);`,
    `const texts = { found: "%d found" }; console.log(texts.found, 2);`,
    `const print = (text, value) => console.log(text, value); print("%s" + "?", "b");`,
  ])("prints as in Node: %s", async (source) => {
    expect(await printed(source)).toBe(printedByNode(source));
  });

  it("is one in TypeScript too", async () => {
    expect(await printed(`const text: string = "%s!"; console.log(text, 1);`, "input.ts")).toBe("1!\n");
  });
});
