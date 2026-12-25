// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8631 — on the Prepared standalone lane ToString and `+` of a built-in function answer the NativeFunction text
// (§20.2.3.5 step 3). Its name part is the implementation's choice, so the programs read the text around the name.
import { afterEach, describe, expect, it, vi } from "vitest";
import { NATIVE_FUNCTION_SOURCE } from "../src/shared/contracts/native-function-source.js";
import {
  abortsAtRunTime,
  agreesWithNode,
  freshRealmOut,
  runnerOptions,
  runPrepared,
} from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const FRAME = "function frame(s) { return s.slice(0, 9) + s.slice(-19); }\n";
const UNKNOWN_TEXT = "+ of a function: its source text, which the closure does not carry";

describe("#8631 — the source text of a built-in function", () => {
  it.each([
    ["a constructor", `var out = frame(Error + "") + frame(String(RegExp));`],
    ["a prototype method and a namespace function", `var out = frame("" + [].map) + frame("" + Math.max);`],
    [
      "a message a function appends to",
      `function add(m) { m += " "; return m; } var out = frame(add(Error)) + add("a");`,
    ],
    ["a wrapper constructor", `var out = frame(String(Number)) + frame(String(Array));`],
    ["a number conversion", `var out = String(+Error);`],
    [
      "a toString of its own",
      `var f = Math.min; f.toString = function () { return "mine"; }; var out = "" + f + frame("" + Math.max);`,
    ],
    [
      "a toString inherited from another constructor",
      `Error.toString = function () { return "mine"; }; Object.prototype.a = 1; var out = "" + TypeError;`,
    ],
    [
      "a toString written on Function.prototype without its name",
      `Object.getPrototypeOf(Math.max).toString = function () { return "all"; }; Object.prototype.a = 1;
       var out = "" + Math.max;`,
    ],
    // (#8338) The realm holds Function.prototype.toString, so it can tell whether a program deleted it.
    ["a program that deletes another property", `var o = { a: 1 }; delete o.a; var out = frame("" + Error);`],
    ["a program that names Reflect", `var r = Reflect; var out = frame("" + Error);`],
    [
      "a deleted Function.prototype.toString",
      `delete Function.prototype.toString; Object.prototype.a = 1; var out = "" + Error + String(frame);`,
    ],
    // (#9269) A realm holds a constructor in part, but it knows which keys the constructor lacks.
    [
      "constructors, in a program whose realm holds the root's methods",
      `Object.prototype.a = 1;
       var out = frame("" + Map) + frame(String(Object)) + [Uint8Array, Promise, Array].map((c) => frame(\`\${c}\`)) + Number(Map);`,
    ],
    [
      "a constructor with conversion methods of its own, and one whose prototype has them",
      `Object.prototype.a = 1;
       Set.toString = function () { return "own " + (this === Set); }; Map.valueOf = function () { return 7; };
       Object.getPrototypeOf(Int8Array).toString = function () { return "inherited"; };
       var out = String(Set) + (Map + 1) + \`\${Int8Array}\` + frame(String(Map));`,
    ],
    [
      "a class that extends a constructor",
      `Object.prototype.a = 1; class A extends Uint8Array {} class B extends Map { static toString() { return "B!"; } }
       var out = String(A) + B;`,
    ],
  ])("answers as node for %s", async (_name, body) => {
    await agreesWithNode(FRAME + body, true, runnerOptions(), freshRealmOut);
  });

  it("is a NativeFunction without a name", async () => {
    const source = `if (Error + "" !== ${JSON.stringify(NATIVE_FUNCTION_SOURCE)}) throw 1;`;
    expect(await runPrepared(source, runnerOptions())).toBe("returned");
  });

  // (#8327, #8950) Every function of a JavaScript source and a bound one keep a text; TypeScript's types are erased.
  it("keeps the abort of a function of a TypeScript source", async () => {
    const options = { ...runnerOptions(), fileName: "test.ts" };
    await abortsAtRunTime(`var f = function () {}; var out = "" + f;`, options, UNKNOWN_TEXT);
  });
});
