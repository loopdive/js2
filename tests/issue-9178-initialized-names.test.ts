// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #9178: a read of a `let`, `const` or class at the top of a file asks whether its declaration has run only where the
 * facts do not show that it has, and a `const` number is the number itself. Each answer is compared with the JS engine's.
 */
import { describe, expect, it } from "vitest";
import { compile } from "../src/test262/test262-prepared-entry.js";
import { binaryOf, check, checkModules, engineAnswerOf, run } from "./helpers/sealed-programs.js";

const POINT = `class Point { constructor(x) { this.x = x; } }`;
/** `ask(read)`: what `read` gives, or the name of the error it throws. */
const ASK = `function ask(read) { try { return read(); } catch (error) { return error.name; } }`;

type Row = readonly [title: string, source: string];

const throwing: readonly Row[] = [
  [
    "a function called before and after the declarations",
    `function all() { return [ask(() => HELD), ask(() => count), ask(() => new Point(1).x)].join(); }
     var early = all(); const HELD = 4; let count = 1; ${POINT}
     function test() { count++; return early + all(); }`,
  ],
  [
    "a declaration that reads itself, or a later one of its statement",
    `var early = ask(() => { function f() { return A; } return ask(f); }) + ask(() => B); const A = 1, B = A + 1; ${POINT}
     function test() { return [early, A, B, new Point(A).x].join(); }`,
  ],
  [
    "a call inside the initializer",
    `function read() { return ask(() => SELF); } const SELF = read() === "ReferenceError" ? 1 : 2; ${POINT}
     function test() { return [SELF, read(), new Point(SELF).x].join(); }`,
  ],
  [
    "a method and a getter that run while a later statement has not",
    `${POINT} class Early { get late() { return ask(() => LATE); } ask() { return ask(() => later); } }
     var early = new Early(), first = [early.late, early.ask()].join(); const LATE = 7; let later = 8;
     function test() { return [first, early.late, early.ask(), new Point(LATE).x].join(); }`,
  ],
  [
    "a function that a built-in calls",
    `${POINT} var first = [1, 2].map(function () { return ask(() => LATE); }).join() + [2, 1].sort(function (a, b) { ask(() => LATE); return a - b; });
     const LATE = 7; function test() { return first + new Point(LATE).x; }`,
  ],
  [
    "a class read before it, whose static field reads a later name",
    `${POINT} var first = ask(function () { return new Late(1).x; }); class Late { constructor(x) { this.x = x; } static y = ask(() => AFTER); }
     const AFTER = 3; function test() { return [first, Late.y, new Late(AFTER).x].join(); }`,
  ],
];

/** Code that the analysis has to find in order to know when it runs. Each also runs once the names have values. */
const hidden: readonly Row[] = [
  [
    "stores",
    `${POINT} function store() { LATE = 1; } var first = [ask(store), ask(() => { [LATE] = [1]; }), ask(() => { ({ LATE } = { LATE: 1 }); }),
       ask(() => { for (LATE of [1]); }), ask(() => { later = 2; })].join(); const LATE = 5; let later = 6;
     function test() { return [first, ask(store), LATE, later, new Point(LATE).x].join(); }`,
  ],
  [
    "a function reached through `new.target`",
    `${POINT} class A { constructor() { this.got = new.target.zz(); } static zz() { return ask(() => LATE); } }
     class B extends A { static zz() { return "B" + ask(() => LATE); } }
     var first = [new A().got, new B().got].join(); const LATE = 5;
     function test() { return [first, A.zz(), B.zz(), new Point(LATE).x].join(); }`,
  ],
  [
    "a function reached through `arguments.callee`",
    `${POINT} function F() { return arguments.callee.zz(); } F.zz = function () { return ask(() => LATE); };
     var first = F(); const LATE = 5; function test() { return [first, F(), F.zz(), new Point(LATE).x].join(); }`,
  ],
  [
    "a getter of a descriptor",
    `${POINT} var first = "none"; function flag() { return (first = ask(() => LATE)); }
     Object.defineProperties({}, { q: { get enumerable() { return flag(); } } }); var one = first; first = "none";
     Object.create({}, { q: { get writable() { return flag(); } } }); var two = first; const LATE = 5;
     function test() { return [one, two, flag(), new Point(LATE).x].join(); }`,
  ],
];

const constants: readonly Row[] = [
  [
    "constants that other constants use",
    `const HELD = 4, NOT_HELD = ~HELD, BOTH = HELD | 1; ${POINT}
     function test() { var p = new Point(BOTH); p.x &= NOT_HELD; return [p.x, HELD, BOTH, -HELD].join(); }`,
  ],
  [
    "a `let` that is stored again, and one that is not",
    `let once = 3, twice = 3; ${POINT}
     function test() { var p = new Point(twice); twice = "s"; return [once, twice, p.x, typeof twice].join(); }`,
  ],
  [
    "an inner name of the same spelling",
    `const N = 1; ${POINT}
     function test() { var p = new Point(N); { const N = "in"; p.y = N; } return [N, p.x, p.y, (function (N) { return N; })(5)].join(); }`,
  ],
];

describe("#9178 names whose declarations have run", { timeout: 120_000 }, () => {
  it.each([...throwing, ...hidden])("still throws for %s", async (_title, source) => {
    const { answer, sealed } = await run(`${ASK} ${source}`);
    expect(answer).toBe(engineAnswerOf(`${ASK} ${source}`));
    expect(sealed).not.toEqual([]);
  });

  it.each(constants)("reads %s", (_title, source) => check(source, ["Point"]));

  it("reads names of other modules", () =>
    checkModules(
      {
        "names.mjs": `export const N = 4; export let count = 0; export function add() { count += N; }
          export class Point { constructor(x) { this.x = x; } }`,
        "main.mjs": `import { N, count, add, Point } from "./names.mjs";
          export function test() { var p = new Point(N); add(); add(); p.x += count; return [p.x, count, N].join(); }`,
      },
      ["Point"],
    ));

  it("still throws for a job that runs while the file awaits", async () => {
    // Nothing can call into a file that awaits, so it tells its answer by throwing.
    const source = `${ASK} ${POINT} var early; Promise.resolve().then(function () { early = ask(() => LATE); });
      await 1; await 1; const LATE = 5; if (early === "ReferenceError" && new Point(LATE).x === 5) throw new Error("seen");`;
    const result = await compile(source, {
      fileName: "main.mjs",
      allowJs: true,
      skipSemanticDiagnostics: true,
      target: "standalone",
      wholeProgram: { kind: "prepared-program-required", version: 1 },
    });
    expect(result.success).toBe(true);
    await expect(WebAssembly.instantiate(result.binary as BufferSource, {})).rejects.toThrow();
  });

  it("drops the check, and the reads of a constant", async () => {
    const reads = `${POINT} function test() { var p = new Point(N); for (var i = 0; i < 9; i++) p.x += N; return p.x; }`;
    const known = await binaryOf(`const N = 3; ${reads}`, "real");
    const stored = await binaryOf(`function f() { return N; } var g = 1 > 2 ? f() : 0; const N = 3; ${reads}`, "real");
    expect(known.length).toBeLessThan(stored.length);
  });
});
