// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9622) Which types the compiler can tell, on the command line and in an editor.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PerformanceReport } from "../src/ir/text/performance-report.js";
import { type CheckedPlace, checkTypes } from "../src/type-check/check-types.js";
import { typesCommand } from "../src/type-check/cli-types.js";
import { typeReport } from "../src/type-check/type-report.js";
import { LspClient } from "./helpers/lsp-client.js";

const SOURCE = `function area(width, height) {
  return width * height;
}
function first(list) {
  return list.length > 0 ? list[0] : null;
}
function read(text) {
  const data = JSON.parse(text);
  return data.size;
}
const size = area(2, 3);
const word = first(["a"]);
const loaded = read("{}");
function never(x) {
  return x;
}
`;

const check = (text: string, file = "a.js") => checkTypes(file, text)!;

/** `kind name: state type` of each declared name and result. */
const declared = (text: string): string[] =>
  check(text)
    .places.filter(({ kind }) => kind !== "expression")
    .map(({ kind, name, state, type }) => `${kind} ${name}: ${state} ${type}`);

describe("the types of a file (#9622)", () => {
  it("tells one type, several, none and code that never runs apart", () => {
    expect(declared(SOURCE)).toEqual([
      "result area: one number",
      "parameter width: one number",
      "parameter height: one number",
      "result first: several string | null | undefined",
      "parameter list: one any[]",
      "result read: unknown ",
      "parameter text: one string",
      "variable data: unknown ",
      "variable size: one number",
      "variable word: several string | null | undefined",
      "variable loaded: unknown ",
      "result never: unused never",
      "parameter x: unused never",
    ]);
  });

  it("names the place that unknown types come from", () => {
    const { causes } = typeReport("a.js", SOURCE, check(SOURCE));
    expect(causes).toEqual([
      expect.objectContaining({
        reason: "what a JSON text holds",
        from: { line: 8, column: 16, text: "JSON.parse(text)" },
        names: 3,
      }),
    ]);
  });

  it("takes what an exported function gets for unknown, and what a conversion makes of it for known", () => {
    expect(declared("export function twice(n) { const m = Number(n); return m * 2; }")).toEqual([
      "result twice: one number",
      "parameter n: unknown undefined",
      "variable m: one number",
    ]);
  });

  it("goes by what a TypeScript file does and not by its annotations", () => {
    const text = 'export function id(x: number) { return x; }\nid("a" as any);\n';
    const { places } = check(text, "a.ts");
    const parameters = places.filter(({ kind }) => kind === "parameter");
    // The entry for the host converts what it gets to a number, and is no code of the file.
    expect(parameters).toMatchObject([
      {
        name: "x",
        state: "several",
        type: "number | string",
        annotationAt: undefined,
      },
    ]);
  });

  it("gives up as soon as nobody wants the result", () => {
    expect(checkTypes("a.js", SOURCE, () => false)).toBeUndefined();
  });

  it("ranks names by the time that a run measured", () => {
    const place = (line: number, reason: string, count: number) => ({
      line,
      work: "looks up a property by name",
      reason,
      count,
    });
    const row = { file: "a.js", wasmFunctions: [], cost: 0, placeCount: 2 };
    const performance: PerformanceReport = {
      schemaVersion: 1,
      functionCount: 2,
      functions: [
        {
          ...row,
          line: 1,
          name: "area",
          time: 0.25,
          places: [place(2, "the type of the parameter `width` is not proven", 3)],
        },
        {
          ...row,
          line: 7,
          name: "read",
          time: 0.75,
          places: [
            place(9, "the type of the variable `data` is not proven", 2),
            place(9, "the type of an intermediate result is not proven", 1),
          ],
        },
      ],
      work: [],
      unproven: [],
    };
    const { costly } = typeReport("a.js", SOURCE, check(SOURCE), performance);
    expect(costly).toEqual({
      names: [
        {
          what: "the variable `data`",
          time: 0.5,
          operations: 2,
          types: [{ state: "unknown", type: "", operations: 2 }],
          lines: [9],
        },
        {
          what: "the parameter `width`",
          time: 0.25,
          operations: 3,
          types: [{ state: "one", type: "number", operations: 3 }],
          lines: [2],
        },
      ],
      others: [{ work: "looks up a property by name", time: 0.25 }],
    });
  });
});

describe("js2wasm types (#9622)", () => {
  const folder = mkdtempSync(join(tmpdir(), "js2-types-"));
  const fileOf = (name: string, text: string): string => {
    const file = join(folder, name);
    writeFileSync(file, text);
    return file;
  };
  afterAll(() => rmSync(folder, { recursive: true }));

  it("writes one line for each finding", () => {
    const file = fileOf("a.js", SOURCE);
    const { output, exitCode } = typesCommand([file]);
    expect(exitCode).toBe(0);
    expect(output).toContain(
      `${file}:8:9: variable \`data\`: unknown (what a JSON text holds, from 8:16 \`JSON.parse(text)\`)`,
    );
    expect(output).toContain(`${file}:4:10: result \`first\`: string | null | undefined`);
    expect(output).not.toContain("`width`");
  });

  it("writes the same as JSON for several files", () => {
    const { output } = typesCommand([fileOf("a.js", SOURCE), fileOf("b.js", "const n = 1;"), "--json"]);
    const reports = JSON.parse(output);
    expect(reports).toHaveLength(2);
    expect(reports[0].counts.names).toEqual({
      one: 6,
      several: 2,
      unknown: 3,
      unused: 2,
    });
    expect(reports[1].names).toEqual([]);
  });

  it("fails for a file with a syntax error", () => {
    const { output, exitCode } = typesCommand([fileOf("c.js", "let = = 1;")]);
    expect(exitCode).toBe(1);
    expect(output).toMatch(/c\.js:1:\d+: error: /);
  });
});

describe("js2wasm lsp (#9622)", () => {
  const uri = "file:///work/a.js";
  let client: LspClient;
  const diagnosticsOf = async (version: number) => {
    const { params } = await client.waitFor(
      ({ method, params }) =>
        method === "textDocument/publishDiagnostics" && (params as { version?: number }).version === version,
    );
    return (
      params as {
        diagnostics: {
          code: string;
          message: string;
          range: { start: object };
        }[];
      }
    ).diagnostics;
  };
  beforeAll(async () => {
    client = new LspClient();
    await client.request("initialize", { capabilities: {} });
    client.notify("textDocument/didOpen", {
      textDocument: { uri, languageId: "javascript", version: 1, text: SOURCE },
    });
  });

  it("marks the names without a known type", async () => {
    const found = await diagnosticsOf(1);
    expect(found.filter(({ code }) => code === "unknown-type").map(({ message }) => message)).toEqual([
      "The compiler cannot tell the type of the result of `read`: what a JSON text holds.",
      "The compiler cannot tell the type of the variable `data`: what a JSON text holds.",
      "The compiler cannot tell the type of the variable `loaded`: what a JSON text holds.",
      expect.stringMatching(/^The compiler cannot tell the type of \d+ expressions that depend on this/),
    ]);
    expect(found.filter(({ code }) => code === "several-types").map(({ range }) => range.start)).toEqual([
      { line: 3, character: 9 },
      { line: 11, character: 6 },
    ]);
  });

  it("writes known types behind the names", async () => {
    const range = {
      start: { line: 0, character: 0 },
      end: { line: 1, character: 0 },
    };
    const hints = await client.request<{ position: object; label: string }[]>("textDocument/inlayHint", {
      textDocument: { uri },
      range,
    });
    expect(hints.map(({ position, label }) => [position, label])).toEqual([
      [{ line: 0, character: 28 }, ": number"],
      [{ line: 0, character: 19 }, ": number"],
      [{ line: 0, character: 27 }, ": number"],
    ]);
  });

  it("explains the expression under the pointer", async () => {
    const hover = await client.request<{ contents: { value: string } }>("textDocument/hover", {
      textDocument: { uri },
      position: { line: 8, character: 15 },
    });
    expect(hover.contents.value).toContain("unknown type (what a JSON text holds, from line 8)");
  });

  it("checks only the last of several changes, and keeps its answers while a text has a syntax error", async () => {
    const change = (version: number, text: string) =>
      client.notify("textDocument/didChange", {
        textDocument: { uri, version },
        contentChanges: [{ text }],
      });
    change(2, "const a = JSON.parse(");
    change(3, 'const a = JSON.parse("1");');
    change(4, "const a = 1;");
    expect(await diagnosticsOf(4)).toEqual([]);
    const versions = client.received.map(({ params }) => (params as { version?: number } | undefined)?.version);
    expect(versions).not.toContain(2);
    expect(versions).not.toContain(3);
  });

  it("ends when the editor says so", async () => {
    expect(await client.stop()).toBe(0);
  });
});

/** Every place lies inside the text. */
it("places are offsets in the text as it was written (#9622)", () => {
  const isInside = ({ start, end }: CheckedPlace): boolean => start >= 0 && start < end && end <= SOURCE.length;
  expect(check(SOURCE).places.every(isInside)).toBe(true);
});
