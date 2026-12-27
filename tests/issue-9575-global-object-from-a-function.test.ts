// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9575) The built-ins a script reads and writes off the global object that a function answers, and the object's own
// `globalThis`.
import { it } from "vitest";
import { scriptPrints } from "./helpers/prepared-module-agreement.js";

it("reads and replaces built-ins of the object a function returns", () =>
  scriptPrints(
    `var root = Function("return this")();
     function globalObject() { return root; }
     const before = typeof globalObject().Map + new (globalObject()["Set"])([1]).size;
     const original = Promise;
     globalObject().Promise = 5;
     console.log(before + " " + Promise + " " + (import("./m.js").constructor === original));`,
    { "m.js": "export {};" },
    "function1 5 true\n",
  ));

it("tells the function from another of its name", () =>
  scriptPrints(
    `function f() { return globalThis; }
     { const f = () => ({ Map: 1 }); console.log("" + f().Map + typeof globalThis.Map); }`,
    {},
    "1function\n",
  ));

it("reads globalThis off the global object", () =>
  scriptPrints(
    `const same = (globalThis.globalThis === this) + typeof globalThis.globalThis;
     console.log(same);`,
    {},
    "trueobject\n",
  ));

it("reads a replaced globalThis", () =>
  scriptPrints(`globalThis.globalThis = 3; console.log("" + globalThis);`, {}, "3\n"));
