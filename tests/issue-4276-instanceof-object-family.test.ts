// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #4276: `instanceof` with a built-in constructor, over a value of unknown type.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { type Row, rowsAgreeWithNode } from "./helpers/rows-in-one-module.js";
import { runTest262File } from "./test262-runner.js";

const ROWS: readonly Row[] = [
  ["an array instanceof Object", `var o: any = [1, 2];\nreturn o instanceof Object;`],
  [
    "a function declaration read as a value instanceof Object",
    `function g() {}\nvar o: any = g;\nreturn o instanceof Object;`,
  ],
  ["a `new Object()` instanceof Object", `var o: any = new Object();\nreturn o instanceof Object;`],
  ["a Number wrapper instanceof Object", `var o: any = new Number(1);\nreturn o instanceof Object;`],
  ["a String wrapper instanceof Object", `var o: any = new String("x");\nreturn o instanceof Object;`],
  ["a Boolean wrapper instanceof Object", `var o: any = new Boolean(true);\nreturn o instanceof Object;`],
  ["a Date instanceof Object", `var o: any = new Date(0);\nreturn o instanceof Object;`],
  ["a RegExp instanceof Object", `var o: any = /a/;\nreturn o instanceof Object;`],
  ["an Error instanceof Object", `var o: any = new Error("x");\nreturn o instanceof Object;`],
  [
    "a user-fnctor instance instanceof Object",
    `function F() { this.x = 1; }\nvar o: any = new F();\nreturn o instanceof Object;`,
  ],
  ["an array instanceof Function", `var o: any = [1];\nreturn o instanceof Function;`],
  ["null instanceof Function", `var o: any = null;\nreturn o instanceof Function;`],
  ["an unboxed number instanceof Function", `var o: any = 1;\nreturn o instanceof Function;`],
  ["a primitive string instanceof Function", `var o: any = "s";\nreturn o instanceof Function;`],
  [
    "an object literal instanceof Object",
    `var o: any = {};
return o instanceof Object;`,
  ],
  [
    "null instanceof Object",
    `var o: any = null;
return o instanceof Object;`,
  ],
  [
    "an unboxed number instanceof Object",
    `var o: any = 1;
return o instanceof Object;`,
  ],
  [
    "an unboxed zero instanceof Object",
    `var o: any = 0;
return o instanceof Object;`,
  ],
  [
    "a primitive string instanceof Object",
    `var o: any = "s";
return o instanceof Object;`,
  ],
  [
    "a primitive boolean instanceof Object",
    `var o: any = false;
return o instanceof Object;`,
  ],
  [
    "undefined instanceof Object",
    `var o: any = undefined;
return o instanceof Object;`,
  ],
  [
    "an object literal instanceof Function",
    `var o: any = {};
return o instanceof Function;`,
  ],
  [
    "an object literal instanceof String",
    `var o: any = {};
return o instanceof String;`,
  ],
  [
    "an object literal instanceof Number",
    `var o: any = {};
return o instanceof Number;`,
  ],
  [
    "an object literal instanceof Boolean",
    `var o: any = {};
return o instanceof Boolean;`,
  ],
  [
    "a Number wrapper instanceof String",
    `var o: any = new Number(1);
return o instanceof String;`,
  ],
  [
    "a String wrapper instanceof Number",
    `var o: any = new String("x");
return o instanceof Number;`,
  ],
  [
    "a Date instanceof RegExp",
    `var o: any = new Date(0);
return o instanceof RegExp;`,
  ],
  [
    "a Number wrapper instanceof Number",
    `var value: any = new Number(1);
return value instanceof Number;`,
  ],
  [
    "a String wrapper instanceof String",
    `var value: any = new String("x");
return value instanceof String;`,
  ],
  [
    "a Boolean wrapper instanceof Boolean",
    `var value: any = new Boolean(false);
return value instanceof Boolean;`,
  ],

  ["an object after typeof", `var object = {};\nreturn typeof object === "object" && object instanceof Object;`],
  ["the result of Object.create", `return Object.create({}, undefined) instanceof Object;`],
  ["a property descriptor", `return Object.getOwnPropertyDescriptor({ a: 1 }, "a") instanceof Object;`],
  [
    "the receiver of a getter that Object.create calls",
    `var result: any = "not called", props = {};
Object.defineProperty(props, "prop", { get: function () { result = this instanceof Object; return {}; }, enumerable: true });
Object.create({}, props);
return result;`,
  ],
  ["a function read as a value", `function g() { return 0; }\nvar h: any = g;\nreturn h instanceof Function;`],
  [
    "a variable before its assignment",
    `var first = h instanceof Function;\nvar h: any = function () {};\nreturn first;`,
  ],
  ["a function assigned later", `var h: any = null;\nh = function () { return 1; };\nreturn h instanceof Function;`],
  [
    "a strict receiver that is a boolean",
    `return (function () { "use strict"; return this instanceof Boolean; }).call(false);`,
  ],
  [
    "wrappers of other kinds and a property with the name of the inner slot",
    `var fake = {};
Object.defineProperty(fake, "[[PrimitiveValue]]", { value: 1 });
return [new Number(1) instanceof String, new String("x") instanceof Boolean, fake instanceof Number].join();`,
  ],
  ["a function that the program calls Number", `function Number() {}\nreturn (3 as any) instanceof Number;`],
];

describe("#4276 instanceof answers as Node", () =>
  rowsAgreeWithNode(ROWS, { compile: { skipSemanticDiagnostics: true } }));

const TEST262_ROOT = new URL("../test262", import.meta.url).pathname;
const CORPUS_AVAILABLE = existsSync(join(TEST262_ROOT, "test", "language", "expressions", "instanceof"));
const FLIPPED = [
  ["language/expressions/instanceof/S11.8.6_A6_T3.js", "`MyFunct instanceof Function` / `instanceof Object`"],
  ["built-ins/Object/create/15.2.3.5-2-2.js", "`newObj instanceof Object` on an `Object.create` result"],
  ["built-ins/Object/create/15.2.3.5-4-2.js", "`newObj instanceof Object`, undefined Properties"],
  ["built-ins/Object/create/15.2.3.5-4-4.js", "`this instanceof Object` inside the Properties accessor"],
  ["built-ins/Object/getOwnPropertyDescriptor/15.2.3.3-4-247.js", "`desc instanceof Object`"],
] as const;

const WRAPPER_FLIPPED = [
  "built-ins/Object/create/15.2.3.5-4-7.js",
  "built-ins/Object/create/15.2.3.5-4-8.js",
  "built-ins/Object/create/15.2.3.5-4-9.js",
  "built-ins/Object/defineProperties/15.2.3.7-2-4.js",
  "built-ins/Object/defineProperties/15.2.3.7-2-6.js",
  "built-ins/Object/defineProperties/15.2.3.7-2-8.js",
] as const;

describe.skipIf(!CORPUS_AVAILABLE)("#4276 — the upstream files this flipped (standalone)", () => {
  for (const [rel, what] of FLIPPED) {
    it(`${rel} — ${what}`, async () => {
      const r = await runTest262File(join(TEST262_ROOT, "test", rel), "issue-4276", 120_000, "standalone");
      expect(r.status, `error: ${r.error ?? r.reason ?? ""}`).toBe("pass");
    }, 180_000);
  }
});

describe.skipIf(!CORPUS_AVAILABLE)("#4276 — wrapper accessor files flipped by the internal brand", () => {
  for (const rel of WRAPPER_FLIPPED) {
    it(
      rel,
      async () => {
        const r = await runTest262File(join(TEST262_ROOT, "test", rel), "issue-4276-wrapper", 120_000, "standalone");
        expect(r.status, `error: ${r.error ?? r.reason ?? ""}`).toBe("pass");
      },
      180_000,
    );
  }
});
