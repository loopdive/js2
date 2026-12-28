// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9864) `js2wasm explain` names the unknowns behind slow code and unused code, and waits that could run together. */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { independentAwaits } from "../src/compiler/independent-awaits.js";
import { unknownsOfSources } from "../src/compiler/program-unknowns.js";
import { compile, compileMulti } from "../src/index.js";
import { formatUnknowns, type Unknown, type UnknownsReport } from "../src/ir/text/unknowns.js";
import type { PerformanceReport } from "../src/ir/text/performance-report.js";
import { ts } from "../src/ts-api.js";
import { keptByUnknowns } from "../src/unreached-declarations.js";

// The path of every user, not the one that this repository's tests set (#9177).
beforeAll(() => void vi.stubEnv("JS2WASM_DEFAULT_PATH", undefined));
afterAll(() => void vi.unstubAllEnvs());
// A compile does not give way to the messages of the test runner.
afterEach(() => new Promise<void>((done) => void setImmediate(done)));

const parse = (text: string, name = "main.js") => ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true);

async function reportOf(source: string): Promise<PerformanceReport> {
  const result = await compile(source, { fileName: "app.js", allowJs: true, performanceReport: "unknowns" });
  expect(result.success, result.errors.map(({ message }) => message).join("\n")).toBe(true);
  return result.performanceReport!;
}
const unknownsOf = async (source: string): Promise<UnknownsReport> => (await reportOf(source)).unknowns!;
const about = ({ unknowns }: UnknownsReport, what: string): Unknown | undefined =>
  unknowns.find((unknown) => unknown.what.includes(what));

const SUM = "let sum = 0; for (let i = 0; i < items.length; i++) sum += items[i].price * items[i].count; return sum;";

describe("#9864 where the unknown types behind slow code come from", () => {
  it("names the place that a value was read from a text, and not each use", async () => {
    const { unknowns } = await unknownsOf(
      `export function sum(text) {\n  const data = JSON.parse(text);\n  const items = data.items;\n  ${SUM}\n}`,
    );
    expect(unknowns[0]).toMatchObject({
      what: "a JSON text can hold anything",
      places: [{ line: 2, code: "JSON.parse(text)" }],
      effect: { kind: "slows" },
      fix: expect.stringContaining("Number(…)"),
    });
    expect(unknowns[0]!.effect.share).toBeGreaterThan(0.9);
  });

  it("has a fix that takes the unknown out of the loop", async () => {
    const source = (copy: string) =>
      `export function sum(given) {\n  ${copy}\n  let s = 0;\n  for (let i = 0; i < 9; i++) s += p.x * p.y;\n  return s;\n}`;
    const [unknown, copied] = await Promise.all([
      reportOf(source("const p = given;")),
      reportOf(source("const p = { x: Number(given.x), y: Number(given.y) };")),
    ]);
    const caller = about(unknown.unknowns!, "outside the program")!;
    expect(caller).toMatchObject({
      places: [{ line: 1 }],
      effect: { reaches: [expect.stringContaining("`given` of `sum`")] },
      fix: expect.stringContaining("Number(…)"),
    });
    const slowLines = ({ functions }: PerformanceReport) =>
      functions.flatMap(({ places }) => places.map(({ line }) => line));
    expect(slowLines(unknown)).toContain(4);
    expect(slowLines(copied)).not.toContain(4);
  });

  it("has no such fix for a text, and none for a function that is called", async () => {
    const { unknowns } = await unknownsOf(
      `export function shout(text) { let out = ""; for (let i = 0; i < text.length; i++) out += text.charAt(i).toUpperCase(); return out; }`,
    );
    expect(unknowns[0]!.what).toContain("outside the program");
    expect(unknowns[0]!.fix).toBeUndefined();
  });

  it("goes through an async function to what it answers", async () => {
    const report = await unknownsOf(
      `async function f(x) { return x; }\nexport async function run(o) {\n  const r = await f(o);\n  return r.a * r.b;\n}`,
    );
    expect(report.unknowns.map(({ what }) => what)).toEqual([expect.stringContaining("outside the program")]);
  });

  it("shows the line of the author where the compiler rewrote the code", async () => {
    const { unknowns } = await unknownsOf("export function run(t) {\n  return eval(t).x + 1;\n}");
    expect(JSON.stringify(unknowns)).not.toContain("__js2");
    expect(unknowns).toContainEqual(
      expect.objectContaining({ what: "code that is made of a text can answer anything" }),
    );
  });

  it("names every place that could change the methods of texts", async () => {
    const report = await unknownsOf(
      `String.foo = function () {};\nexport function run(text) {\n  String.foo();\n  const n = text.trim().length;\n  String.foo();\n  return n;\n}`,
    );
    expect(about(report, "methods of texts")!.places.map(({ line }) => line)).toEqual([1, 3, 5]);
  });

  it("names what could change the methods of texts", async () => {
    const lower = (key: string) =>
      unknownsOf(
        `const table = { a: 1 };\nexport function run(text, key) {\n  return text.trim().length + table${key};\n}`,
      );
    const [any, spelled] = await Promise.all([lower("[key]"), lower(".a")]);
    expect(about(any, "methods of texts")).toMatchObject({ places: [{ line: 3, code: "table[key]" }] });
    expect(about(spelled, "methods of texts")).toBeUndefined();
  });

  it("finds none in code of known types", async () => {
    const { unknowns, isUntraced } = await unknownsOf(
      `const items = [{ price: 1.5, count: 2 }];\nexport function sum() { ${SUM} }`,
    );
    expect({ unknowns, isUntraced }).toEqual({ unknowns: [], isUntraced: false });
  });

  it("leaves the module as it is, and is only there when asked for", async () => {
    const source = `export function sum(text) { const items = JSON.parse(text); ${SUM} }`;
    const [asked, usual] = await Promise.all([
      compile(source, { fileName: "app.js", allowJs: true, performanceReport: "unknowns" }),
      compile(source, { fileName: "app.js", allowJs: true }),
    ]);
    expect(usual.performanceReport!.unknowns).toBeUndefined();
    expect(Buffer.from(asked.binary).equals(Buffer.from(usual.binary))).toBe(true);
  });
});

describe("#9864 what keeps unused functions", () => {
  const LIBRARY = "export function used() {} export function other() {} export class Big {}";
  const kept = (main: string, library = LIBRARY) => {
    const sources = [parse(library, "lib.js"), parse(main)];
    const { places, functions } = keptByUnknowns(sources, sources[1]!, false);
    return { places: places.map((place) => place.getText()), count: functions.length };
  };

  it("counts what would go without the place", () =>
    expect(kept('import * as lib from "./lib.js"; export const go = (name) => lib[name]() + lib.used();')).toEqual({
      places: [expect.stringContaining("lib")],
      count: 2,
    }));

  it("counts variables that hold functions", () =>
    expect(
      kept(
        'import * as lib from "./lib.js"; export const go = (n) => lib[n]();',
        "export const a = () => 1; export const b = function () {}; export const c = 1;",
      ).count,
    ).toBe(2));

  it("names a place in a function that is left out itself", () =>
    expect(
      kept(
        'import * as lib from "./lib.js"; function idle(n) { return lib[n](); } export const go = () => lib.used();',
      ),
    ).toMatchObject({ places: ["lib"], count: 2 }));

  it("names eval", () =>
    expect(kept("function idle() {} export const run = (text) => eval(text);")).toMatchObject({ places: ["eval"] }));

  it("finds nothing where the names are spelled", () =>
    expect(kept('import { used } from "./lib.js"; export const go = () => used();').count).toBe(0));

  it("is a part of the report", async () => {
    const files = {
      "./lib.js": "export function used(x) { return x + 1; }\nexport function other(x) { return x + 2; }",
      "./main.js":
        'import * as lib from "./lib.js";\nexport function go(name, n) { return lib[name](n) + lib.used(n); }',
    };
    const { performanceReport } = await compileMulti(files, "./main.js", {
      allowJs: true,
      performanceReport: "unknowns",
    });
    const found = performanceReport!.unknowns!.unknowns.find(({ effect }) => effect.kind === "keeps");
    expect(found).toMatchObject({ places: [{ line: 2 }], effect: { count: 1 } });
  });
});

describe("#9864 waits that could run together", () => {
  const groups = (body: string) =>
    independentAwaits(parse(`async function load(id) { ${body} }`)).map((waits) =>
      waits.map(({ name }) => name.getText()),
    );

  it.each([
    ["two calls", "const a = await f(id); const b = await g(id);", [["a", "b"]]],
    ["a pattern", "const { a } = await f(id); const b = await g(id);", [["{ a }", "b"]]],
    [
      "only those before one that needs them",
      "const a = await f(); const b = await g(); const c = await h(a); const d = await k(b);",
      [
        ["a", "b"],
        ["c", "d"],
      ],
    ],
  ])("groups %s", (_, body, expected) => expect(groups(body)).toEqual(expected));

  it.each([
    ["one that uses the first", "const a = await f(id); const b = await g(a);"],
    ["one that uses a part of the first", "const { a } = await f(id); const b = await g(a);"],
    ["the same call twice", "const a = await reader.read(); const b = await reader.read();"],
    ["work between them", "const a = await f(id); log(a); const b = await g(id);"],
    ["waits that are there for what they do", "await f(id); await g(id);"],
    ["a promise that was started before", "const a = await first; const b = await second;"],
    [
      "what a function of the file reads",
      "const a = await f(id); const b = await g(); function g() { return h(); } const h = () => a;",
    ],
    [
      "what a method of the file reads",
      "const a = await f(id); const b = await o.g(); const o = { g() { return a; } };",
    ],
    ["a resource", "await using a = await f(id); const b = await g(id);"],
    ["an operand that stores", "const a = await f(id); const b = await g((id = 1));"],
  ])("leaves %s", (_, body) => expect(groups(body)).toEqual([]));

  it.each([
    [
      "let a = await f(id); const b = await g(`two  spaces`);",
      "let [a, b] = await Promise.all([f(id), g(`two  spaces`)]);",
    ],
    [
      "const a = await (f(id), g(id)); const b = await g(1);",
      "const [a, b] = await Promise.all([(f(id), g(id)), g(1)]);",
    ],
    ["const a = await f(id // the id\n + 1); const b = await g(1);", undefined],
  ])("keeps the code of %s", (body, expected) => {
    const source = parse(`async function load(id) { ${body} }\nexport {};`);
    expect(unknownsOfSources([source], source, false).awaits.map(({ together }) => together)).toEqual([expected]);
  });

  it("writes the same waits at once", async () => {
    const { awaits } = await unknownsOf(
      `export async function load(id) {\n  const a = await f(id);\n  const b = await g(id);\n  return a + b;\n}
async function f(x) { return x; }\nasync function g(x) { return x; }`,
    );
    expect(awaits).toMatchObject([{ lines: [2, 3], together: "const [a, b] = await Promise.all([f(id), g(id)]);" }]);
  });
});

describe("#9864 the text of the report", () => {
  const NO_COSTS = { costs: [], isOverLimit: false };
  const place = (line: number) => ({ file: "app.js", line, column: 1, code: "table[key]" });

  it("tells that all places must go, and what the fix is", () => {
    const text = formatUnknowns({
      unknowns: [
        {
          what: "this could be anything",
          places: [1, 2, 3, 4, 5, 6].map(place),
          effect: { kind: "slows", share: 0.5, count: 1, reaches: ["`a`"] },
          fix: "spell it out",
        },
      ],
      isUntraced: false,
      analysis: NO_COSTS,
      awaits: [],
    });
    expect(text).toContain("50.0 %  app.js:1  table[key]");
    expect(text).toContain("slows 1 place, through `a`");
    expect(text).toContain("the same at app.js:2, app.js:3, app.js:4 and 2 more: only without all of them");
    expect(text).toContain("fix: spell it out");
  });

  it("does not claim that a program has none where it could not follow the values", () => {
    expect(formatUnknowns({ unknowns: [], isUntraced: true, analysis: NO_COSTS, awaits: [] })).toMatch(
      /^js2 can not follow the values/,
    );
    expect(formatUnknowns({ unknowns: [], isUntraced: false, analysis: NO_COSTS, awaits: [] })).toMatch(
      /^unknowns: none/,
    );
  });
});
