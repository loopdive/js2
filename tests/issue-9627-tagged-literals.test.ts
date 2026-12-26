// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #9627: code that runs only for one tag, as `case "Leaf":`, finds only the fields of the literals that have it. Each
 * program answers as in the JS engine. Beside it stand the texts of the reads of a field with the tags of the objects
 * that the analysis finds there; `?` is one without a constant tag.
 */
import { describe, expect, it } from "vitest";
import { analyzeMultiSource } from "../src/checker/index.js";
import { knownTypes } from "../src/ir/analysis/object-flow/known-types.js";
import { objectsOf } from "../src/ir/analysis/object-flow/known.js";
import { ts } from "../src/ts-api.js";
import { randomTagProgram } from "./helpers/random-tag-program.js";
import { checkLiterals, engineAnswerOf, POINT, run } from "./helpers/sealed-programs.js";

/** For each `n.x`: the tags of the objects that `n` can be, or `null` beside them. */
function tagsAtReads(source: string): Record<string, string> {
  const files = { "./program.ts": `${source} test();` };
  const { entryFile, checker } = analyzeMultiSource(files, "./program.ts", undefined, { allowJs: true });
  const known = knownTypes(entryFile, checker, { isCompiled: true, isScript: true });
  const found: Record<string, string> = {};
  const visit = (node: ts.Node): void => {
    if (ts.isPropertyAccessExpression(node) && node.getText().startsWith("n.") && node.name.text !== "type") {
      const value = known.expression(node.expression);
      const tags = objectsOf(value).map((object) => object.constantOf("type") ?? "?");
      const others = [...value.types].filter((type) => typeof type === "string");
      found[node.getText()] = [...new Set([...tags.sort(), ...others])].join();
    }
    ts.forEachChild(node, visit);
  };
  visit(entryFile);
  return found;
}

const NODES = `var a = { type: "A", x: 1 }, b = { type: "B", x: "two", y: 2 }, c = { type: "C", z: null };`;
const program = (ask: string, values = "a, b, c", change = ""): string => `
var out = [];
${NODES} ${change}
${ask}
function test() {
  for (const v of [${values}]) try { out.push(ask(v)); } catch (e) { out.push(e instanceof TypeError); }
  return out.join();
}`;

type Row = [name: string, source: string, tags: Record<string, string>];
const [A, B, C] = ['"A"', '"B"', '"C"'];
const ALL = `${A},${B},${C}`;

describe("#9627 literals with a tag", { timeout: 120_000 }, () => {
  it.each<Row>([
    [
      "switch, with a default",
      program(
        `function ask(n) { switch (n.type) { case "A": return n.x; case "B": return n.y; default: return n.z; } }`,
      ),
      { "n.x": A, "n.y": B, "n.z": C },
    ],
    [
      "clauses that run into the next one",
      program(`function ask(n) { var s = ""; switch (n.type) {
        case "A": s += n.x; case "B": s += n.y; break; case "C": s += n.z; default: s += n.w; } return s; }`),
      { "n.x": A, "n.y": `${A},${B}`, "n.z": C, "n.w": C },
    ],
    [
      "a default in the middle",
      program(`function ask(n) { var s = ""; switch (n.type) {
        case "A": s += n.x; break; default: s += n.z; case "B": s += n.y; } return s; }`),
      { "n.x": A, "n.z": C, "n.y": `${B},${C}` },
    ],
    [
      "clauses with blocks and one that a `break` leaves only sometimes",
      program(`function ask(n) { var s = ""; switch (n.type) {
        case "A": { s += n.x; if (s > 1) break; } case "B": { s += n.y; break; } case "C": s += n.z; } return s; }`),
      { "n.x": A, "n.y": `${A},${B}`, "n.z": C },
    ],
    [
      "a label that is no literal",
      program(
        `var tag = "B"; function ask(n) { switch (n.type) { case tag: return n.x; case "C": return n.z; default: return n.y; } }`,
      ),
      { "n.x": ALL, "n.z": C, "n.y": `${A},${B}` },
    ],
    [
      "if and else",
      program(
        `function ask(n) { if (n.type === "A") return n.x; else if ("B" !== n.type) return n.z; else return n.y; }`,
      ),
      { "n.x": A, "n.z": C, "n.y": B },
    ],
    [
      "&&, ||, ! and ?:",
      program(
        `function ask(n) { return (n.type === "A" && n.x) || (n.type !== "B" || n.y) + (!(n.type === "C") ? n.w : n.z); }`,
      ),
      { "n.x": A, "n.y": B, "n.w": `${A},${B}`, "n.z": C },
    ],
    [
      "null and undefined, for which the question throws",
      program(`function ask(n) { return n.type === "A" ? n.x : n.z; }`, "a, null, c, undefined"),
      { "n.x": A, "n.z": C },
    ],
    [
      "an optional chain, which asks null too",
      program(`function ask(n) { return n?.type === "A" ? n.x : n.z; }`, "a, null, c"),
      { "n.x": `${A},${C},null`, "n.z": `${A},${C},null` },
    ],
    [
      "== converts nothing here, but is not asked",
      program(`function ask(n) { return n.type == "A" ? n.x : n.z; }`),
      { "n.x": ALL, "n.z": ALL },
    ],
    [
      "numbers, and texts that look like them",
      program(
        `function ask(n) { switch (n.type) { case 0x10: return n.x; case "16": return n.y; case 0: return n.z; } }`,
        `{ type: 16.0, x: 1 }, { type: "16", y: 2 }, { type: 0, z: 3 }, { type: -0, z: 4 }`,
      ),
      { "n.x": "16,?", "n.y": '"16",?', "n.z": "0,?" },
    ],
    [
      "a name that gets another value",
      program(`function ask(n) { if (n.type === "A") { n = b; return n.y; } return n.z; }`),
      { "n.y": B, "n.z": `${B},${C}` },
    ],
    [
      "a parameter that `arguments` changes",
      program(`function ask(n) { if (n.type === "A") { arguments[0] = b; return n.y; } }`),
      { "n.y": `${ALL},undefined` },
    ],
    [
      "a function that runs later",
      program(`function ask(n) { const read = n.type === "A" ? () => n.x : () => n.z; return read(); }`),
      { "n.x": A, "n.z": `${B},${C}` },
    ],
    [
      "a function that finds the next value of a `var`",
      program(`function ask() { var fs = [], s = ""; for (var n of [a, b, c]) if (n.type === "A") fs.push(() => n.z);
        for (const f of fs) s += f(); return s; }`),
      { "n.z": `${ALL},undefined` },
    ],
    [
      "the same with a `const`, which has one value",
      program(`function ask() { var fs = [], s = ""; for (const n of [a, b, c]) if (n.type === "A") fs.push(() => n.x);
        for (const f of fs) s += f(); return s; }`),
      { "n.x": A },
    ],
    [
      "a function declaration, which another clause calls",
      program(
        `function ask(n) { switch (n.type) { case "A": return get(); case "B": function get() { return n.x; } default: return n.y; } }`,
      ),
      { "n.x": ALL, "n.y": `${B},${C}` },
    ],
    [
      "a question within another one",
      program(
        `function ask(n) { if (n.type !== "A") { switch (n.type) { case "A": return n.x; case "B": return n.y; default: return n.z; } } }`,
      ),
      { "n.x": "", "n.y": B, "n.z": C },
    ],
  ])("%s", async (_, source, tags) => {
    expect((await run(source)).answer).toBe(engineAnswerOf(source));
    expect(tagsAtReads(source)).toEqual(tags);
  });

  const ask = `function ask(n) { return n.type === "A" ? n.x : n.y; }`;
  it.each<[change: string, tags: Record<string, string>]>([
    [`b.type = "A";`, { "n.x": `${A},?`, "n.y": `${C},?` }],
    [`b.type = "B";`, { "n.x": `${A},?`, "n.y": `${C},?` }],
    [`delete b.type;`, { "n.x": `${A},?`, "n.y": `${C},?` }],
    [`Object.assign(b, { type: "A" });`, { "n.x": `${A},?`, "n.y": `${C},?` }],
    [`Object.defineProperty(b, "type", { value: "A" });`, { "n.x": `${A},?`, "n.y": `${C},?` }],
    [`Object.defineProperty(b, "type", { get: () => "A" });`, { "n.x": `${A},?`, "n.y": `${C},?` }],
    [`for (var k of ["type"]) b[k] = "A";`, { "n.x": `${A},?`, "n.y": `${C},?` }],
    [`b = { type: "A", ...{ type: "B" }, y: 3 };`, { "n.x": `${A},?`, "n.y": `${B},${C},?` }],
    [`b = { type: "A", type: "B", y: 3 };`, { "n.x": `${A},?`, "n.y": `${B},${C},?` }],
    [`b = { type: "A", get type() { return "B"; }, y: 3 };`, { "n.x": `${A},?`, "n.y": `${B},${C},?` }],
    [`b = { __proto__: { type: "A" }, x: 3 };`, { "n.x": `${A},?`, "n.y": `${B},${C},?` }],
    [`b = { type: a.type, x: 3 };`, { "n.x": `${A},?`, "n.y": `${B},${C},?` }],
  ])("no constant tag after %s", async (change, tags) => {
    const source = program(ask, "a, b, c", change);
    expect((await run(source)).answer).toBe(engineAnswerOf(source));
    expect(tagsAtReads(source)).toEqual(tags);
  });

  it("gives each kind of node of a tree a struct with its own fields", async () => {
    const nodes = [
      `{ type: "Num", value: v }`,
      `{ type: "Add", left: l, right: r }`,
      `{ type: "Neg", value: l }`,
      `{ type: "Name", value: "x" }`,
    ];
    const source = `${POINT} var p = new P(1, 2);
      function num(v) { return ${nodes[0]}; } function add(l, r) { return ${nodes[1]}; }
      function neg(l) { return ${nodes[2]}; } function name() { return ${nodes[3]}; }
      function run(n) {
        switch (n.type) {
          case "Num": return n.value;
          case "Add": return run(n.left) + run(n.right);
          case "Neg": return -run(n.value);
          case "Name": return n.value.length;
        }
      }
      function test() { return run(add(num(5), neg(add(num(1), name())))) + p.who(); }`;
    await checkLiterals(source, nodes);
  });

  it.each([1, 2, 3])("random objects and questions, seed %i", async (seed) => {
    const source = randomTagProgram(seed);
    expect((await run(source)).answer).toBe(engineAnswerOf(source));
  });
});
