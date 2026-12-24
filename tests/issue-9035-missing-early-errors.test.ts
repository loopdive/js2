// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9035 — syntax errors that the TypeScript parser tolerates or does not know.
import { expect, it } from "vitest";
import { detectEarlyErrors } from "../src/compiler/early-errors/index.js";
import { ts } from "../src/ts-api.js";

const errors = (source: string, moduleGoal = false): string[] =>
  detectEarlyErrors(ts.createSourceFile("a.js", source, ts.ScriptTarget.Latest, true), {
    moduleGoal,
    scriptGoal: !moduleGoal,
  }).map(({ message }) => message);

const REFUSED: Record<string, readonly string[]> = {
  "Expression expected after binary operator": [
    "var g = function* () { yield 3 + yield 4; };",
    "class A { *g() { yield 3 + yield 4; } }",
    "1 + ;",
  ],
  "Expression expected before a property access": ["/a//.source;"],
  "Octal escape sequences are not allowed in template strings": [
    "`\\00`;",
    "`\\8`;",
    "`a${1}\\1`;",
    "`\\1${1}`;",
    "`${1}\\9${2}`;",
    "f`${`\\1`}`;",
    "`\\1```;",
  ],
  "';' or a line terminator expected after a class field": [
    "class C { a b }",
    "class C { a /* no line */ m() {} }",
    "class C { static a = 1 b = 2; }",
    "(class { 'x' y; });",
  ],
};

it.each(Object.entries(REFUSED))("reports: %s", (message, sources) => {
  for (const source of sources) expect(errors(source), source).toContain(message);
});

it("reports a deferred import of anything but a namespace", () => {
  for (const clause of ["x", "{ x }", "x, * as ns", "x, { y }"])
    expect(errors(`import defer ${clause} from "./m.js";`, true), clause).toContain(
      "A deferred import takes a namespace only: import defer * as name",
    );
});

it("takes what is next to them", () => {
  const scripts = [
    "function* g() { yield (3 + (yield 4)); yield yield 1; }",
    "/a/ / 2; (/a/).source; /a/.source;",
    "f`\\00 ${1} \\8`; `\\\\1 \\0`; `${f`\\1`}`;",
    "class C { a; b\n c /* \n */ m() {} static\n d; get\n e() {} 'f' = 1; ['g']; *h() {} i }",
  ];
  for (const source of scripts) expect(errors(source), source).toEqual([]);
  for (const source of [
    "import defer * as ns from './m.js';",
    "import defer from './m.js';",
    "import { defer } from './m.js';",
  ])
    expect(errors(source, true), source).toEqual([]);
});
