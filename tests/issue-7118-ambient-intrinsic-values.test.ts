// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7118 — a built-in constructor (`TypeError`, `Object`, `String`, …) read as a value.

import { describe, expect, it } from "vitest";
import { allAnswers } from "./helpers/both-answers.js";
import { intrinsicUseVerdicts, runModuleInit } from "./helpers/ambient-intrinsic-probe.js";

const run = (source: string) => runModuleInit(source, { fileName: "issue-7118-intrinsics.js" });

const NAMES = [
  "Error",
  "TypeError",
  "RangeError",
  "ReferenceError",
  "SyntaxError",
  "EvalError",
  "URIError",
  "Object",
  "Array",
  "String",
  "Number",
  "Boolean",
  "Symbol",
];

// Each source throws unless the intrinsic read answers exactly as node does.
// Value uses only: `typeof`, identity, an alias or parameter that is itself
// only compared, a conditional branch, an argument to a member callee.
const VALUE_USES: Record<string, string> = {
  sameIdentity: `if (TypeError !== TypeError) { throw "#5"; } if (TypeError === RangeError) { throw "#6"; }`,
  aliasTypeof: `var x = TypeError; if (typeof x !== "function") { throw "#20"; }`,
  aliasIdentity: `var x = TypeError; if (x !== TypeError) { throw "#21"; }`,
  parameterTypeof: `function f(c) { return typeof c; } if (f(TypeError) !== "function") { throw "#22"; }`,
  conditionalBranch: `var x = true ? TypeError : RangeError; if (x !== TypeError) { throw "#23"; }`,
  ...Object.fromEntries(
    NAMES.map((name) => [`identity:${name}`, `var x = ${name}; if (x !== ${name}) { throw "#${name}"; }`]),
  ),
};

// A member read off a built-in, directly or through another name.
const MEMBER_READS: Record<string, string> = {
  protoMethod: `if (typeof Error.prototype.toString !== "function") { throw "#7"; }`,
  protoConstructor: `if (TypeError.prototype.constructor !== TypeError) { throw "#8"; }`,
  inheritedCall: `if (typeof TypeError.call !== "function") { throw "#9"; }`,
  functionProto: `if (typeof Function.prototype !== "function") { throw "#10"; }`,
  nameRead: `if (TypeError.name !== "TypeError") { throw "#3"; } if (Error.name !== "Error") { throw "#4"; }`,
  aliasProtoConstructor: `var C = TypeError; if (C.prototype.constructor !== C) { throw "#11"; }`,
  aliasInheritedCall: `var C = TypeError; if (typeof C.call !== "function") { throw "#12"; }`,
  aliasHasOwnProperty: `var C = Object; if (typeof C.hasOwnProperty !== "function") { throw "#13"; }`,
  aliasProtoPush: `var A = Array; if (typeof A.prototype.push !== "function") { throw "#14"; }`,
  reAlias: `var x = TypeError; var y = x; if (typeof y.call !== "function") { throw "#15"; }`,
  conditionalReceiver: `if ((true ? TypeError : RangeError).prototype.constructor !== TypeError) { throw "#16"; }`,
};

// The same after an `Object.getPrototypeOf` in the program.
const SEEDED = "function seed(o) { return Object.getPrototypeOf(o); }\n";
const SEEDED_READS: Record<string, string> = {
  errorToString: `if (typeof Error.prototype.toString !== "function") { throw "#11"; }`,
  inheritedIdentity: `if (Array.prototype.hasOwnProperty !== Object.prototype.hasOwnProperty) { throw "#12"; }`,
  ownIdentity: `if (Array.prototype.toString === Object.prototype.toString) { throw "#13"; }`,
  functionCall: `if (typeof Function.prototype.call !== "function") { throw "#14"; }`,
  absentMember: `if (Number.prototype.push !== undefined) { throw "#15"; }`,
};
const MORE_SEEDED_READS: Record<string, string> = {
  protoConstructor: `if (TypeError.prototype.constructor !== TypeError) { throw "#16"; }`,
  inheritedCall: `if (typeof TypeError.call !== "function") { throw "#17"; }`,
  functionProto: `if (typeof Function.prototype !== "function") { throw "#18"; }`,
  dataMember: `if (Error.prototype.message !== "") { throw "#19"; }`,
  nativeError: `if (typeof RangeError.prototype.toString !== "function") { throw "#20"; }`,
  viaAlias: `var E = Error; if (typeof E.prototype.toString !== "function") { throw "#21"; }`,
};
const PARAMETER_READ = `function f(c) { return c.prototype.constructor === c; } if (!f(RangeError)) { throw "#17"; }`;

const seeded = (rows: Record<string, string>) =>
  Object.entries(rows).map(([name, text]) => [`seeded ${name}`, SEEDED + text] as const);

describe("#7118 — built-in constructors as values", () => {
  it.each([
    ...Object.entries(VALUE_USES),
    ...Object.entries(MEMBER_READS),
    ...seeded(SEEDED_READS),
    ...seeded(MORE_SEEDED_READS),
    ["a member read of a parameter", PARAMETER_READ] as const,
  ])("%s", async (_name, source) => {
    expect(() => new Function(source)()).not.toThrow();
    expect(await run(source)).toEqual({ threw: false });
  });

  it("a wrong statement about a constructor throws", async () => {
    expect(await run(`if (typeof Object !== "object") { throw "#neg"; }`)).toEqual({ threw: true });
  });

  it("leaves a user declaration with a built-in's name to its own binding", async () => {
    const { js2, node } = await allAnswers(
      `function Error(a, b) { return a; }\nexport function probe() { var c = Error; return c.length; }`,
    );
    expect(js2).toEqual(node);
  });

  // The admission predicate itself, against a real checker with the lib loaded.
  describe("isAmbientIntrinsicValueUse", () => {
    const intrinsicUses = (source: string): boolean[] => intrinsicUseVerdicts(source, "Error");

    it("admits a lib-only value use", () => {
      expect(intrinsicUses(`var c = Error; if (typeof c !== "function") { throw 1; }`)).toEqual([true]);
    });
    it("refuses the same use when a script declaration merges with the lib one", () => {
      expect(
        intrinsicUses(`function Error(a, b) { return a; } var c = Error; if (typeof c !== "function") { throw 1; }`),
      ).toEqual([false]);
    });
    it("refuses a member read, directly and through an alias", () => {
      expect(intrinsicUses(`var n = Error.name;`)).toEqual([false]);
      expect(intrinsicUses(`var c = Error; var n = c.name;`)).toEqual([false]);
    });
  });
});
