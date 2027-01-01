// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { addFrameworks, announcementOf, rewriteTest } from "./dogfood/own-tests/checkout.mjs";
import { REGISTRY_IN_NODE_SOURCE } from "./dogfood/own-tests/registry.mjs";
import { resultOfFile, runInNode, writeProgram } from "./dogfood/own-tests/run.mjs";
import { TYPES_FILE, checkReturns, signaturesOf } from "./dogfood/own-tests/types.mjs";

const root = mkdtempSync(join(tmpdir(), "own-tests-types-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const write = (file: string, text: string) => writeFileSync(join(root, file), text);

describe("return values of npm packages against their type definitions", () => {
  it("describes what the functions of a module take and return", () => {
    write(
      "described.d.ts",
      `export function one(text: string, more?: { deep: boolean }): string | null;
       export function two(...all: number[]): Array<"a" | "b">;
       export const notAFunction: number;
       export function branded(): string & { brand: true };
       export function pair(): [a: number, b?: string];
       export function made(): Map<string, number>;
       export function anything(): unknown;
       declare const _default: { (x: string): number };
       export default _default;`,
    );
    expect(signaturesOf(join(root, "described.d.ts"))).toEqual({
      one: [
        {
          parameters: [
            "string",
            { oneOf: ["undefined", { properties: { deep: { oneOf: [{ is: false }, { is: true }] } }, optional: [] }] },
          ],
          required: 1,
          returns: { oneOf: [{ is: null }, "string"] },
        },
      ],
      two: [{ parameters: [], required: 0, rest: "number", returns: { array: { oneOf: [{ is: "a" }, { is: "b" }] } } }],
      default: [{ parameters: ["string"], required: 1, returns: "number" }],
      branded: [{ parameters: [], required: 0, returns: { allOf: ["string"] } }],
      pair: [
        {
          parameters: [],
          required: 0,
          returns: { tuple: ["number", { oneOf: ["undefined", "string"] }], least: 1, most: 2 },
        },
      ],
      made: [{ parameters: [], required: 0, returns: { instanceOf: "Map" } }],
    });
  });

  it("describes a module that is a function", () => {
    write("whole.d.ts", "declare function f(x: number): string;\ndeclare namespace f { let y: number }\nexport = f;");
    expect(signaturesOf(join(root, "whole.d.ts"))[""]).toEqual([
      { parameters: ["number"], required: 1, returns: "string" },
    ]);
  });

  it.each([
    ["modules", "mjs", "export const", 'import * as made from "made"; import test from "node:test";'],
    ["CommonJS", "cjs", "exports.", 'const made = require("made"); const test = require("node:test");'],
  ])("finds the functions of %s that break their definitions", async (_, extension, declare, imports) => {
    const base = join(root, extension);
    mkdirSync(base);
    addFrameworks(base);
    const functions = {
      right: "(x) => x + 1",
      wrong: "(x) => String(x)",
      called: "(x) => x",
      unused: "(x) => x",
      date: "() => 5",
    };
    const source = Object.entries(functions).map(([name, body]) => `${declare} ${name} = ${body};`);
    writeFileSync(join(base, `index.${extension}`), source.join("\n").replaceAll("exports. ", "exports."));
    const declared = Object.keys(functions).map(
      (name) => `export function ${name}(x: number): ${name === "date" ? "Date" : "number"};`,
    );
    writeFileSync(join(base, "index.d.ts"), declared.join("\n"));
    const file = `a.test.${extension}`;
    writeFileSync(
      join(base, file),
      rewriteTest(
        `${imports}\ntest("t", () => { made.right(1); made.wrong(1); made.date(1); made.called("as it should not"); });`,
        {
          toFrameworks: "./.own-tests",
          usesMocha: false,
          announcement: announcementOf(file),
        },
      ),
    );
    writeFileSync(join(base, "package.json"), JSON.stringify({ name: "made", main: `index.${extension}` }));
    const definitions = { file: join(base, "index.d.ts"), from: "made" };
    expect(checkReturns({ root: base, base, name: "made", testFiles: [file] }, definitions)).toEqual({
      from: "made",
      files: 1,
    });
    const program = { name: "program", framework: "node:test", registry: REGISTRY_IN_NODE_SOURCE, typed: true };
    const result = await runInNode(writeProgram(base, [file], program).directory);
    const { names, statuses, errors } = resultOfFile(result, TYPES_FILE);
    const said = (name: string) => {
      const index = names.indexOf(`index.${extension} ${name}`);
      return statuses[index] === true ? "fits" : errors[index];
    };
    expect(result.fatal ?? null).toBeNull();
    expect(said("right")).toBe("fits");
    expect(said("wrong")).toContain("returned");
    expect(said("date")).toContain("returned");
    expect(said("called")).toContain("no test calls it");
    expect(said("unused")).toContain("no test calls it");
  });
});
