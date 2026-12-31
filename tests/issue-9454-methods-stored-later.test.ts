// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #9454: a method that the program stores on a prototype after the first instance, and never replaces, is a direct call
 * with typed values. Each program runs with such calls, without them, and in the JS engine; the three answers are the same.
 */
import { describe, expect, it } from "vitest";
import { checkCalls, REPORT, textOf } from "./helpers/sealed-programs.js";

/** An instance is made at once, and `install` gives the class its method afterwards. */
const LATE = `${REPORT}
function P(x) { this.x = x; }
var first = new P(1);
function scale(n, m) { return this.x * n + m; }
function other(n, m) { return "other"; }
var install = function (fn) { P.prototype.scale = fn; };
`;

const program = (code: string): string => `${LATE}${code}
  function test() { run(); return out.join(); }`;

const CALL = "first.scale";

describe("#9454 methods that are stored later", { timeout: 120_000 }, () => {
  it("take their arguments and give their result without boxes", async () => {
    const source = program("install(scale); function run() { out.push(first.scale(2.5, 0.5)); }");
    await checkCalls(source, [CALL]);
    const [header] = (await textOf(source, "scale__body_0")).split("\n");
    expect(header).toMatch(/f64.*f64.*\(result f64\)/);
    expect(header).not.toMatch(/eqref|externref/);
  });

  it.each([
    [
      "no method yet, then one",
      "function run() { t(() => first.scale(2, 3)); install(scale); t(() => first.scale(2, 3)); }",
    ],
    [
      "a method on the parent of a class",
      `class Q { constructor(x) { this.x = x; } base() { return "b"; } }
       function R(x) { this.x = x; } R.prototype = Object.create(P.prototype); var r = new R(5), q = new Q(6);
       function run() { t(() => r.scale(2, 3)); install(scale); t(() => r.scale(2, 3)); t(() => first.scale(1, 1)); Q.prototype.up = scale; t(() => q.up(2, 3) + q.base()); }`,
      [CALL, "q.base", "q.up", "r.scale"],
    ],
    [
      "a yield in the arguments",
      `function* g() { t(() => 0); out.push(first.scale(yield 1, 3)); } install(scale);
       function run() { var i = g(); i.next(); i.next(4); }`,
      [CALL],
    ],
    ["never one", "function run() { t(() => first.scale(2, 3)); if (id(false)) install(scale); }"],
    [
      "an argument that stores the method comes too late",
      `function run() { t(() => first.scale((install(scale), 2), 3)); t(() => first.scale(2, 3)); }`,
    ],
    [
      "the arguments run before a call without a method throws",
      `var log = ""; function note(n) { log += n; return n; }
       function run() { t(() => first.scale(note(2), note(3))); install(scale); t(() => first.scale(note(4), note(5))); out.push(log); }`,
    ],
    [
      "missing and extra arguments",
      `install(scale); function run() { t(() => first.scale(2)); t(() => first.scale()); t(() => first.scale(1, 2, out.push("extra"))); }`,
    ],
    [
      "a receiver that can be undefined or null",
      `install(scale); var none, nil = null;
       function pick(i) { return i === 0 ? none : i === 1 ? nil : first; }
       function run() { for (var i = 0; i < 3; i++) t(() => pick(i).scale(2, out.push("a"))); }`,
      ["pick(i).scale"],
    ],
    [
      "two stores of the same function",
      "install(scale); function run() { t(() => first.scale(2, 3)); install(scale); t(() => first.scale(2, 3)); }",
    ],
  ] as [string, string, string[]?][])("%s", (_, code, calls = [CALL]) => checkCalls(program(code), calls));

  it("inherit it, also where only one of two classes has it", () =>
    checkCalls(
      program(`function Q(x) { this.x = x; } Q.prototype = new P(0); function R(x) { this.x = x; }
        var all = [first, new Q(2), new R(3)];
        function run() { for (var k = 0; k < 2; k++) { for (var i = 0; i < 3; i++) t(() => all[i].scale(2, 3)); install(scale); } }`),
      ["all[i].scale"],
    ));

  it("keep a shorter method of one class beside a later one of another", () =>
    checkCalls(
      program(`function Q(x) { this.x = x; } Q.prototype.scale = function (n) { return n + this.x; };
        var all = [first, new Q(2)];
        function run() { for (var k = 0; k < 2; k++) { for (var i = 0; i < 2; i++) t(() => all[i].scale(2, 3)); install(scale); } }`),
      ["all[i].scale"],
    ));

  it("find a method that a condition stored before the first instance", () =>
    checkCalls(
      program(`function Q(x) { this.x = x; } if (id(true)) Q.prototype.up = function (n) { return this.x + n; };
        function R(x) { this.x = x; } if (id(false)) R.prototype.up = function (n) { return this.x + n; };
        var q = new Q(1), r = new R(2); function run() { t(() => q.up(2)); t(() => r.up(3)); }`),
      ["q.up", "r.up"],
    ));

  it.each([
    [
      "another function replaces it",
      "install(scale); function run() { t(() => first.scale(2, 3)); install(other); t(() => first.scale(2, 3)); }",
    ],
    ["one of two is chosen", "install(id(true) ? scale : other); function run() { t(() => first.scale(2, 3)); }"],
    [
      "an instance gets its own",
      "install(scale); function run() { t(() => first.scale(2, 3)); first.scale = other; t(() => first.scale(2, 3)); }",
    ],
    [
      "a prototype between them gets one",
      `install(scale); function Q(x) { this.x = x; } Q.prototype = new P(0); var q = new Q(4);
       function run() { t(() => q.scale(2, 3)); Q.prototype.scale = other; t(() => q.scale(2, 3)); }`,
    ],
    [
      "Object.prototype has another one",
      "Object.prototype.scale = other; function run() { t(() => first.scale(2, 3)); install(scale); t(() => first.scale(2, 3)); }",
    ],
    [
      "a getter gives it",
      `Object.defineProperty(P.prototype, "scale", { get: function () { out.push("get"); return scale; } });
       function run() { t(() => first.scale(2, 3)); t(() => first.scale(2, 3)); }`,
    ],
    [
      "each store makes another closure",
      `function make(k) { P.prototype.scale = function (n) { return this.x * n + k; }; }
       function run() { make(1); t(() => first.scale(2)); make(5); t(() => first.scale(2)); }`,
    ],
    [
      "it is no function",
      "function run() { t(() => first.scale(2, 3)); P.prototype.scale = 7; t(() => first.scale(2, 3)); t(() => first.scale + 1); }",
    ],
    [
      "it looks at its arguments",
      "install(function () { return arguments.length + this.x; }); function run() { t(() => first.scale(2, 3)); }",
    ],
  ])("are ordinary calls where %s", (_, code) => checkCalls(program(code), []));

  // (#10736) The place then has the one function or undefined, and the call tests which.
  it.each([
    [
      "undefined replaces it",
      "install(scale); function run() { t(() => first.scale(2, 3)); install(undefined); t(() => first.scale(2, 3)); }",
    ],
    [
      "it is deleted",
      "install(scale); function run() { t(() => first.scale(2, 3)); delete P.prototype.scale; t(() => first.scale(2, 3)); }",
    ],
    [
      "a method from before the first instance is deleted",
      `function Q(x) { this.x = x; } Q.prototype.up = function (n) { return this.x + n; }; var q = new Q(1);
       function run() { t(() => q.up(2)); if (id(true)) delete Q.prototype.up; t(() => q.up(2)); }`,
      "q.up",
    ],
    [
      "it is deleted under a key that is not spelled",
      "install(scale); function run() { t(() => first.scale(2, 3)); delete P.prototype[id('sc') + 'ale']; t(() => first.scale(2, 3)); }",
    ],
    [
      "the prototype is frozen first",
      "Object.freeze(P.prototype); install(scale); function run() { t(() => first.scale(2, 3)); }",
    ],
  ] as [string, string, string?][])("are direct calls where %s", (_, code, call = CALL) =>
    checkCalls(program(code), [call]),
  );

  it("run on every other `this` through the function object", () =>
    checkCalls(
      program(`install(scale); var o = { x: 5, scale: scale }, f = scale;
        function run() { t(() => first.scale(2, 3)); t(() => o.scale(1, 1)); t(() => f.call({ x: "3" }, 2, 1)); t(() => f.call(7, 2, 1));
          t(() => first.scale === scale); t(() => first.scale.length + first.scale.name); }`),
      [],
    ));

  it("read as values before and after the store", () =>
    checkCalls(
      program(`function run() { out.push(typeof first.scale, first.scale === undefined); install(scale);
        out.push(typeof first.scale, first.scale === scale); t(() => first.scale("2", 3)); }`),
      [CALL],
    ));
});
