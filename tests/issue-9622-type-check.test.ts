// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9622) Which types the compiler can tell, on the command line and in an editor.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { pathToFileURL } from "node:url";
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

const programOf = (files: Record<string, string>, entry = Object.keys(files).at(-1)!) => checkTypes({ files, entry })!;
const check = (text: string, file = "./a.js") => programOf({ [file]: text }).get(file)!;
const report = (text: string, performance?: PerformanceReport) =>
  typeReport("./a.js", programOf({ "./a.js": text }), () => "a.js", performance);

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
      "variable data: guessed Record<string, any>",
      "variable size: one number",
      "variable word: several string | null | undefined",
      "variable loaded: unknown ",
      "result never: unused never",
      "parameter x: unused never",
    ]);
  });

  it("names the place that unknown types come from", () => {
    const { causes } = report(SOURCE);
    expect(causes).toEqual([
      expect.objectContaining({
        reason: "what a JSON text holds",
        from: { line: 8, column: 16, text: "JSON.parse(text)" },
        names: 2,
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
    const { places } = check(text, "./a.ts");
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

  const LIBRARY = "export function area(w, h) { return w * h; }\nexport const read = (text) => JSON.parse(text);\n";

  it("follows what the entry imports into the other files and back", () => {
    const program = programOf({
      "./lib.js": LIBRARY,
      "./main.js": 'import { area, read } from "./lib.js";\nconst a = area(2, 3);\nconst b = read("1");\n',
    });
    const named = (file: string) => program.get(file)!.places.filter(({ kind }) => kind !== "expression");
    expect(named("./lib.js").slice(0, 3)).toMatchObject(["area", "w", "h"].map((name) => ({ name, type: "number" })));
    expect(named("./main.js")).toMatchObject([
      { name: "a", state: "one", type: "number" },
      { name: "b", state: "unknown", unknown: { from: { file: "./lib.js", start: LIBRARY.indexOf("JSON") } } },
    ]);
  });

  it("knows a name that only gets what an import gives", () => {
    const main = 'import { area } from "./lib.js";\nconst same = area;\nconst a = same(2, 3);\n';
    const { places } = programOf({ "./lib.js": LIBRARY, "./main.js": main }).get("./main.js")!;
    expect(places.filter(({ kind }) => kind === "variable")).toMatchObject([
      { name: "same", type: "Function" },
      { name: "a", type: "number" },
    ]);
  });

  it("knows the rest where one of the imports is missing", () => {
    const main = 'import { area } from "./lib.js";\nimport { x } from "missing";\nconst a = area(2, 3), b = x;\n';
    const { places } = programOf({ "./lib.js": LIBRARY, "./main.js": main }).get("./main.js")!;
    expect(places.filter(({ kind }) => kind === "variable")).toMatchObject([
      { name: "a", state: "one", type: "number" },
      { name: "b", state: "unknown" },
    ]);
  });

  /** `name: state type` of what is a guess. */
  const guessed = (text: string): string[] =>
    check(text)
      .places.filter(({ kind, state }) => kind !== "expression" && state === "guessed")
      .map(({ kind, name, type }) => `${kind} ${name}: ${type}`);

  it("guesses that other code calls an exported function as the file does", () => {
    const text = "export function twice(n) { return n; }\nexport const four = () => twice(2);\n";
    expect(guessed(text)).toEqual([
      "result twice: number",
      "parameter n: number",
      "variable four: Function",
      "result four: number",
    ]);
    expect(guessed("export function twice(n) { return n; }")).toEqual([]);
    // Its own calls do not count, but the comparison does.
    expect(guessed("export function down(n) { return n > 0 ? down(n - 1) : n; }")).toEqual([
      "result down: number",
      "parameter n: number",
    ]);
  });

  it("guesses from the use what comes from outside", () => {
    const text = `export function area(shape) { return shape.width * shape.height; }
export function names(list) { const all = []; for (let i = 0; i < list.length; i++) all.push(list[i].name.trim()); return all; }
export function pick(items, test) { return items.filter((item) => test(item) && item.id > 3); }
export function isText(value) { return typeof value === "string"; }
export function keep(value) { return value; }
`;
    expect(guessed(text)).toEqual([
      "result area: number",
      "parameter shape: Record<string, any>",
      "parameter list: any[]",
      "result pick: any[]",
      "parameter items: any[]",
      "parameter test: Function",
      "result undefined: boolean",
      "parameter item: Record<string, any>",
    ]);
  });

  it("guesses from the use what JSON texts, global names and missing modules give", () => {
    const text = `import * as files from "node:fs";
const settings = JSON.parse(files.readFileSync("a.json", "utf8"));
const width = settings.width;
for (const user of settings.users) user.name.trim();
export const wide = width * 2;
document.querySelector("p").addEventListener("click", (event) => event.clientX * 2);
files.readFile("b", (error, text) => { const short = text.trim(); });
`;
    expect(guessed(text)).toEqual([
      "variable settings: Record<string, any>",
      "variable width: number",
      "variable user: Record<string, any>",
      "parameter event: Record<string, any>",
      "parameter text: string",
      "variable short: string",
    ]);
  });

  it("follows a value through calls, variables and properties", () => {
    const text = `class Reader {
  constructor(input) { this.input = input; this.at = 0; }
  next() { return this.input.charCodeAt(this.at++); }
}
export function read(input) { const reader = new Reader(input); return reader.next(); }
`;
    expect(guessed(text)).toEqual([
      "parameter input: string",
      "result next: number",
      "result read: number",
      "parameter input: string",
    ]);
  });

  it("guesses what a module gives as a namespace", () => {
    const program = programOf({
      "./lib.js": "export const size = 3;\n",
      "./main.js": 'import * as lib from "./lib.js";\nconst wide = lib.size * 2;\nconst size = lib.size;\n',
    });
    const names = program.get("./main.js")!.places.filter(({ kind }) => kind === "variable");
    expect(names).toMatchObject([{ name: "wide" }, { name: "size", state: "guessed", type: "number" }]);
  });

  it("guesses that other code leaves exported objects as they are", () => {
    const text = `export const options = { size: 3 };
export class Box {
  constructor(width) { this.width = width; }
  scaled() { const { size } = options; return this.times(size); }
  times(by) { return by * 2; }
}
export function box() { return new Box("a"); }
`;
    expect(guessed(text)).toEqual([
      "variable options: Record<string, any>",
      "parameter width: string",
      "variable size: number",
      "parameter by: number",
    ]);
  });

  it("gives up as soon as nobody wants the result", () => {
    expect(checkTypes({ files: { "./a.js": SOURCE }, entry: "./a.js" }, () => false)).toBeUndefined();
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
    const { costly } = report(SOURCE, performance);
    expect(costly).toEqual({
      names: [
        {
          what: "the variable `data`",
          time: 0.5,
          operations: 2,
          types: [{ state: "guessed", type: "Record<string, any>", operations: 2 }],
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

  it("writes one line for each finding", async () => {
    const file = fileOf("a.js", SOURCE);
    const { output, exitCode } = await typesCommand([file]);
    expect(exitCode).toBe(0);
    expect(output).toContain(
      `${file}:8:9: variable \`data\`: Record<string, any> (a guess: what a JSON text holds, from 8:16 \`JSON.parse(text)\`)`,
    );
    expect(output).toContain(`${file}:4:10: result \`first\`: string | null | undefined`);
    expect(output).not.toContain("`width`");
  });

  it("tells a guess from what is certain", async () => {
    const file = fileOf("guess.js", "export const same = (x) => x;\nexport const one = () => same(1);\n");
    const { output } = await typesCommand([file]);
    expect(output).toContain(`${file}:1:22: parameter \`x\`: number (a guess: value from outside the file`);
    expect(output).toContain("A guess holds for as long as");
  });

  it("writes the same as JSON for several files", async () => {
    const { output } = await typesCommand([fileOf("a.js", SOURCE), fileOf("b.js", "const n = 1;"), "--json"]);
    const reports = JSON.parse(output);
    expect(reports).toHaveLength(2);
    expect(reports[0].counts.names).toEqual({
      one: 6,
      several: 2,
      guessed: 1,
      unknown: 2,
      unused: 2,
    });
    expect(reports[1].names).toEqual([]);
  });

  it("shows each file of a program once, also where it is given too", async () => {
    fileOf("package.json", '{ "type": "module" }');
    const lib = fileOf("lib.js", "export const twice = (n) => n * 2;");
    fileOf("old.cjs", "module.exports = 1;");
    const main = fileOf(
      "main.js",
      'import { twice } from "./lib.js";\nimport old from "./old.cjs";\nconst n = twice(old);',
    );
    const reports = JSON.parse((await typesCommand([lib, main, "--json"])).output);
    expect(reports.map(({ file }: { file: string }) => basename(file))).toEqual(["lib.js", "main.js"]);
    // A CommonJS file is not read, and what it gives is a guess.
    expect(reports[0].names[0]).toMatchObject({ text: "n", state: "guessed", type: "number", from: { text: "old" } });
    expect(reports[0].names[0].from.file).toMatch(/main\.js$/);
  });

  it("fails for a file with a syntax error", async () => {
    const { output, exitCode } = await typesCommand([fileOf("c.js", "let = = 1;")]);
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
          severity: number;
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

  it("shows a guess as one", async () => {
    const uri = "file:///work/guess.js";
    const text = "export function same(x) { return x; }\nexport function one() { return same(1); }\n";
    client.notify("textDocument/didOpen", { textDocument: { uri, languageId: "javascript", version: 7, text } });
    expect((await diagnosticsOf(7)).map(({ code, severity }) => [code, severity])).toEqual([
      ["guessed-type", 3],
      ["guessed-type", 3],
      ["guessed-type", 3],
    ]);
    const { contents } = await client.request<{ contents: { value: string } }>("textDocument/hover", {
      textDocument: { uri },
      position: { line: 0, character: 21 },
    });
    expect(contents.value).toContain("`number`, a guess that holds for as long as");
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

  it("checks a document again when a file that it imports changes in the editor", async () => {
    const folder = mkdtempSync(join(tmpdir(), "js2-lsp-"));
    const [lib, main] = ["lib.mjs", "main.mjs"].map((name) => join(folder, name));
    writeFileSync(lib!, "export const f = () => 1;");
    writeFileSync(main!, "");
    const libUri = pathToFileURL(lib!).href;
    const mainUri = pathToFileURL(main!).href;
    const open = (uri: string, text: string) =>
      client.notify("textDocument/didOpen", {
        textDocument: { uri, languageId: "javascript", version: 1, text },
      });
    const found = (message: RegExp | undefined) =>
      client.waitFor(({ method, params }) => {
        const { uri, diagnostics } = (params ?? {}) as { uri?: string; diagnostics?: { message: string }[] };
        if (method !== "textDocument/publishDiagnostics" || uri !== mainUri) return false;
        return message ? diagnostics!.some((each) => message.test(each.message)) : diagnostics!.length === 0;
      });
    open(mainUri, 'import { f } from "./lib.mjs";\nconst a = f();\n');
    await found(undefined);
    open(libUri, "export const f = () => 1;");
    client.notify("textDocument/didChange", {
      textDocument: { uri: libUri, version: 2 },
      contentChanges: [{ text: 'export const f = () => JSON.parse("1");' }],
    });
    await found(/the variable `a`: what a JSON text holds/);
    rmSync(folder, { recursive: true });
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
