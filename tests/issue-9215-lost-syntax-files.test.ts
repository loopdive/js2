// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9215 — syntax and Annex B files the Prepared path lost: the legacy statics of a RegExp subclass, `delete` of a
// string's own keys, patterns that assign `arguments` or a name the library declares, and a program without statements.
import { describe, expect, it } from "vitest";
import { observePreparedExecutionJobResult } from "../scripts/test262-prepared-request.mjs";
import {
  abortsAtRunTime,
  agreesWithNode,
  freshRealmOut,
  runnerOptions,
  runPrepared,
} from "./helpers/prepared-node-agreement.js";

const SLOW = 120_000;
const agrees = (_name: string, source: string) => agreesWithNode(source, true, runnerOptions(), freshRealmOut);
const TRIES = `var out = []; function t(f) { try { out.push(String(f())); } catch (e) { out.push(e instanceof TypeError); } }`;

describe("#9215 — the legacy statics of RegExp", () => {
  // V8 does not have the proposal's receiver check, so the answer is written here.
  const throws = (name: string, body: string, answer: string) =>
    it(
      name,
      async () => {
        const run = (out: string) =>
          runPrepared(`${body}\nif (out !== ${JSON.stringify(out)}) throw 1;`, runnerOptions());
        expect(await run(answer)).toBe("returned");
        expect(await run(`${answer}!`)).toBe("threw");
      },
      SLOW,
    );
  throws(
    "a subclass, and one of a subclass, gets a TypeError from each accessor, unless it has the property itself",
    `${TRIES} class M extends RegExp {} class N extends M { static get lastMatch() { return "own"; } }
t(() => M.input); t(() => { M.input = ""; }); t(() => M.$_); t(() => { M["$_"] = ""; }); t(() => M["$&"]); t(() => M["$+"]);
t(() => M.lastMatch); t(() => M["$\`"]); t(() => M["$'"]); t(() => M.$1); t(() => N.$9); t(() => N.lastMatch); t(() => N.rightContext);
out = out.join();`,
    `${"true,".repeat(11)}own,true`,
  );
  throws(
    "a program without a function of its own",
    `class M extends RegExp {} var out; try { M.input; out = "read"; } catch (e) { out = "" + (e instanceof TypeError); }`,
    "true",
  );

  it(
    "RegExp's own end the program: the last match is not recorded",
    () =>
      abortsAtRunTime(
        `class M extends RegExp {} /a(b)/.exec("ab"); var x = RegExp.$1;`,
        runnerOptions(),
        "a legacy static of %RegExp%, whose last match is not recorded",
      ).then(() => undefined),
    SLOW,
  );
});

describe("#9215 — delete of a string's own keys", () => {
  it.each([
    [
      "sloppy code answers false for its length and an index below it",
      `function f(s) { return [delete s[1], delete s[2], delete s["1"], delete s["01"], delete s.length, delete s.foo].join(); }
var out = [f("ab"), f(""), f(5), f(true), f({ 1: 2 }), delete "Test262"[100], delete ""[0]].join("|");`,
    ],
    [
      "strict code throws a TypeError",
      `${TRIES} function f(s) { "use strict"; t(() => delete s[1]); t(() => delete s.length); t(() => delete s[2]); }
f("ab"); f(5); out = out.join();`,
    ],
  ])("%s", agrees, SLOW);
});

describe("#9215 — patterns that assign a name with a declaration of its own", () => {
  it.each([
    [
      "the function's own arguments object",
      `function a() { [arguments] = [5]; return arguments; }
function b() { ({ arguments } = { arguments: 6 }); return arguments; }
function c(p) { var before = arguments[0]; ({ x: [arguments = arguments.length] } = { x: [] }); return before + "," + arguments; }
function d(p) { [...arguments] = [1, 2, 3]; p = 9; return arguments.length + "," + arguments[0]; }
function e(p) { for ([arguments] of [[1], [2]]) ; return arguments; }
function f(p) { var held = arguments; [(arguments)] = [2]; p = 9; return held[0] + "," + arguments; }
function* g(p) { [arguments] = [p + 1]; yield arguments; }
var out = [a(), b(), c(7, 8), d(7), e(7), f(7), g(1).next().value].join("|");`,
    ],
    [
      "a lexical of the script that the library declares too, by a shorthand",
      `let eval, name; var Node; function f() { ({ eval = 3 } = {}); return eval; }
({ name } = { name: 4 }); ({ Node } = { Node: 5 }); var out = [f(), name, { name }.name, Node, { Node }.Node].join();`,
    ],
  ])("%s", agrees, SLOW);
});

describe("#9215 — the execution report of a program", () => {
  const request = { backend: "wasmgc", target: "standalone" };
  const report = (rows: number, binaryBytes: number, emitted = rows, source = "#!\n") => {
    const units = (count: number) => Array.from({ length: count }, (_, index) => `unit-${index}`);
    const observed = {
      actualRuntimeContext: "GENUINE_FIXED_CONSTRUCTION_AND_INSTANCE",
      actualBinary: "MATCHED_ACTUAL_ENGINE_OPERAND",
      actualImports: "MATCHED_ACTUAL_ENGINE_OPERAND",
      base: {
        requestedTarget: request.target,
        backend: request.backend,
        units: {
          sources: ["test.js"],
          original: units(rows),
          emitted: units(emitted),
          physical: units(emitted),
          abi: units(rows),
        },
      },
      success: true,
      errors: [],
      binaryBytes,
    };
    const compiler = { preparedRuntimeExecutionJobObservation: () => observed };
    return observePreparedExecutionJobResult(compiler, {}, {}, request, source, 1, 1).emittedUnits;
  };

  it("a program without statements has no units and an empty module", () => {
    expect(report(0, 8)).toBe(0);
    expect(report(2, 100)).toBe(2);
  });

  it("comments and space are no statement", () => {
    expect(report(0, 8, 0, "#! x\n/* a\n// */ // import './a.js';\n")).toBe(0);
  });

  // The compiler drops an import that does not resolve, without an error.
  it.each(["import './missing.js';", "export * from './missing.js'; // c", "var x;", "'//';"])(
    "a source with a statement needs units: %s",
    (source) => {
      expect(() => report(0, 8, 0, source)).toThrow(/units/);
    },
  );

  it("a program that lost its units or its module has no report", () => {
    expect(() => report(0, 100)).toThrow(/units/);
    expect(() => report(2, 8)).toThrow(/units/);
    expect(() => report(2, 8, 0)).toThrow(/units/);
  });
});
