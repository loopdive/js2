// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9264) `Function` texts that a program puts together from the members of object literals, against Node; the realm
// library that such a text names; and the time a chain of conditionals takes to compile.
import { describe, expect, it } from "vitest";
import { literalDynamicCodeTexts } from "../src/ir/eval/literal-dynamic-code.js";
import { inlinedEvalEdits } from "../src/ir/eval/inline-eval-text.js";
import { holdsGlobalObjectIn, namesLibrary, type RealmLibrary } from "../src/ir/realm-library/demand.js";
import { applyEdits } from "../src/shared/written-over-source.js";
import { ts } from "../src/ts-api.js";
import { agreesWithNode, runnerOptions, runPrepared } from "./helpers/prepared-node-agreement.js";
import { printsAsNode } from "./helpers/prepared-print-agreement.js";

describe("#9264 texts from the members of object literals", () => {
  it("run as in Node, whatever the function around the call is", () =>
    printsAsNode(`
      const rows = [{ name: "a", source: "Array" }, { name: "m", source: "Object.getPrototypeOf(new Map())" },
        { name: "none", source: "Missing" }, { name: "seven", source: "3 + 4" } ];
      rows.forEach((row) => {
        try { row.value = new Function("return " + row.source)(); } catch (e) { row.value = e.name; }
      });
      print([rows[0].value === Array, rows[1].value === Map.prototype, rows[2].value, rows[3].value].join());
      const add = { params: "a, b", body: "return a + b" };
      print(((it) => Function(it.params, it.body))(add)(2, 3));`));

  it("run for a constructor in a variable of its name", () =>
    printsAsNode(`
      const held = () => Object.getPrototypeOf(function* () {}).constructor;
      const GeneratorFunction = held();
      print(typeof new GeneratorFunction()().next);
      class Own { constructor(text) { this.text = text; } }
      const make = (AsyncFunction) => new AsyncFunction("return 1");
      print(make(Own).text);`));

  it("are the constant ones, each once", () => {
    const texts = literalDynamicCodeTexts(
      "test.js",
      `var l = [{ s: "a" }, { s: "b", t: 1 }, { s: "a" }, { s: x }, { t: "c" }]; l.map((r) => Function("return " + r.s));`,
      true,
    );
    expect(texts.map(({ pieces }) => pieces)).toEqual([["return a"], ["return b"], ["return undefined"]]);
  });
});

it("a function that returns an object of the realm answers that object (#9264)", () =>
  printsAsNode(`
    function map() { return Map; }
    function math() { return Math; }
    function nan() { return NaN; }
    const M = map();
    print([M === Map, new M([[1, 2]]).size, math().max(1, 2), math() === Math].join());
    print(nan());`));

describe("#9264 the library a program names", () => {
  const TEMPORAL = { name: "temporal", globals: ["Temporal"], members: ["toTemporalInstant"], isLarge: true } as const;
  const names = (source: string, library: RealmLibrary = TEMPORAL): boolean => {
    const host = ts.createCompilerHost({});
    const file = ts.createSourceFile("test.js", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
    const program = ts.createProgram(
      ["test.js"],
      { allowJs: true, noLib: true },
      {
        ...host,
        getSourceFile: (name) => (name === "test.js" ? file : undefined),
      },
    );
    return namesLibrary(program.getTypeChecker(), file, [], true, library, {
      absent: new Set(),
      isHeld: () => holdsGlobalObjectIn([file]),
    });
  };
  const row = `var g = { global: globalThis }, row = { source: "Temporal" };`;

  it.each([
    ["the value is added to a text only", `${row} f("return " + row.source);`, false],
    ["`this` is only asked for its constructor", `function E() { this instanceof E; } f("Temporal");`, false],
    ["the value may be a key", `${row} f("return " + row.source); g.global[row.source];`, true],
    ["nothing reads the value by its name", `${row} f(row);`, true],
    ["the value is taken apart", `${row} f("return " + row.source); var { source } = row;`, true],
    ["the value is read by a string", `${row} f("return " + row.source); f(row["source"]);`, true],
    [
      "a class tests its instances itself",
      `class C { static [Symbol.hasInstance](o) {} } this instanceof C; f("Temporal");`,
      true,
    ],
    ["the global object may be read by any key", `function E() { f(this); } f("Temporal");`, true],
  ])("where %s: `%s`", (_label, source, expected) => {
    expect(names(source)).toBe(expected);
  });

  it("where the library is not large, by any data", () => {
    const library = { name: "small", globals: ["Temporal"], members: [] };
    expect(names(`${row} f("return " + row.source);`, library)).toBe(true);
  });

  it("knows the texts that the rewrite of a call wrote for the program", () => {
    const source = `var row = { s: "a" }; Function("return " + row.s); Function("return b");`;
    const file = ts.createSourceFile("test.js", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
    const facts = { isBuiltin: () => true, observesGlobalObject: false, mayReplaceEval: false, isOnlyScript: true };
    const written = applyEdits(
      source,
      inlinedEvalEdits(file, {
        ...facts,
        runsScript: () => false,
        isHostsEval: () => false,
        isValidScript: () => true,
      }),
    );
    const rows = literalDynamicCodeTexts("test.js", written, true);
    expect(rows.map(({ text, isComposed }) => [text.includes("return a"), isComposed])).toEqual([
      [true, true],
      [false, undefined],
    ]);
  });

  it("gives the timers to a text the program composes", async () => {
    // The helper's Node realm has no timers.
    const source = `
      const go = (row) => Function("return typeof " + row.source)();
      function call(name) { return Function("return typeof " + name)(); }
      if (go({ source: "setTimeout" }) !== "function" || call("clearTimeout") !== "function") throw 1;`;
    expect(await runPrepared(source, runnerOptions())).toBe("returned");
  });
});

it("a chain of conditionals does not double the compile with each one (#9264)", async () => {
  const chain = Array.from({ length: 40 }, (_, index) => `x === "${index}" ? ${index % 2 ? index : `"s${index}"`} : `);
  const source = `function pick(x) { return ${chain.join("")}undefined; } var out = pick("39") + "|" + pick("2");`;
  await agreesWithNode(source, true, runnerOptions());
}, 60_000);
