// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7354 F0 — the strict Prepared front door applies the ordinary compile's #3418 dead-binding elision
// (`elideDeadTopLevelBindings`) to a one-source graph. A top-level `var` whose initializer has no effect and whose
// name is mentioned nowhere else no longer has to lower: the test262 runtime shim (`var print = …`,
// `var $262 = {…}`) stops refusing every row. A binding that is named anywhere, an initializer that can run code,
// and a graph of several sources keep every statement, so the program refuses exactly as before or runs as node.
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { describe, expect, it } from "vitest";
import { detectEarlyErrors } from "../src/compiler/early-errors/index.js";
import { elideDeadTopLevelBindings } from "../src/deadcode-elide.js";
import { compile as ordinaryCompile } from "../src/index.js";
import { instantiateWithRuntime } from "./equivalence/helpers.js";
import { ts } from "../src/ts-api.js";
import { instantiatePreparedArtifact } from "../src/test262/test262-prepared-runtime.js";
import {
  compile as preparedCompile,
  compileMulti,
  requiredPreparedEmission,
  requiredPreparedFrontendFailure,
  type Test262CompileOptions,
} from "../src/test262/test262-prepared-entry.js";
import { abortsAtRunTime, ENGINE_REFUSED_REGEXP, yieldToRpc } from "./helpers/prepared-node-agreement.js";

// The elision is measured by where the path refuses: these programs keep or drop a binding whose function body
// refuses. (#7354 U) Under abort bodies that body would compile to the run-time abort instead, so they are compiled
// without them (the entry's test seam), as the elision's verdicts were stated.
const compile = (source: string, options: Test262CompileOptions, elide?: Parameters<typeof preparedCompile>[2]) =>
  preparedCompile(source, options, elide, "refuse");

// The runner's options for a Script test (scripts/test262-worker.mjs): semantic diagnostics skipped, goal stated.
const options = (target: "standalone" = "standalone"): Test262CompileOptions =>
  ({
    wholeProgram: Object.freeze({ kind: "prepared-program-required" as const, version: 1 as const }),
    backend: "wasmgc",
    target,
    sourceMap: false,
    optimize: false,
    emitWat: false,
    fileName: "test.js",
    allowJs: true,
    skipSemanticDiagnostics: true,
    inferModuleStrictArguments: false,
    scriptGoal: true,
  }) as Test262CompileOptions;

const messages = (result: { errors: readonly { message: string }[] }) => result.errors.map((error) => error.message);

/** Compile through the strict Prepared entry, run the top-level code and report whether it threw. */
async function run(source: string): Promise<"returned" | "threw"> {
  await yieldToRpc();
  const result = await compile(source, options());
  expect(messages(result)).toEqual([]);
  expect(requiredPreparedEmission(result)).toBeDefined();
  try {
    (instantiatePreparedArtifact(result).instance.exports.__module_init as (() => void) | undefined)?.();
    return "returned";
  } catch (error) {
    expect((error as object).constructor.name).toBe("Exception");
    return "threw";
  }
}

/** What node does with the same Script in a fresh realm. */
function node(source: string): "returned" | "threw" {
  try {
    vm.runInNewContext(source, {});
    return "returned";
  } catch {
    return "threw";
  }
}

async function refusal(source: string, target: "standalone" = "standalone"): Promise<string> {
  await yieldToRpc();
  const result = await compile(source, options(target));
  expect(result.success).toBe(false);
  return messages(result).join("\n");
}

// A dead binding whose initializer refuses when it is kept: the closure's body is a `debugger` statement ((#7354 C2) it
// read `this`, which binds now; then `new.target`, which lowers now). (#7354 F1) A function expression is a value now,
// so the closure's body, not its shape, is what refuses.
const DEAD = "var o = { m: function () { debugger; } };";
const CLOSURE = "unsupported tail statement LastStatement";
const SHIM = readFileSync(new URL("../scripts/test262-fyi-runtime.js", import.meta.url), "utf8");

// Programs beside a dropped binding; `@` is the asserted value (1 right, 2 wrong). (#7354 F1) Each dropped closure
// holds a `debugger` statement, so the unelided program (the verdict test below) still refuses fast instead of lowering a realm.
const RUNS = [
  ["an unused object with a function-valued property", `${DEAD} var r = 1; if (r !== @) throw 1;`],
  ["an unused function expression", "var g = function (v) { debugger; }; var r = 1; if (r !== @) throw 1;"],
  ["the test262 runtime shim", `${SHIM}var r = 1; if (r !== @) throw 1;`],
  [
    "two unused bindings that name each other",
    "var a = { f: function () { b; debugger; } }; var b = { g: function () { a; debugger; } }; var r = 1; if (r !== @) throw 1;",
  ],
  [
    "a statement whose declarators are all unused",
    `var o = { m: function () { debugger; } }, k = 2; var r = 1; if (r !== @) throw 1;`,
  ],
  ["a hoisted function used before its declaration", `if (f() !== @) throw 1; function f() { return 1; } ${DEAD}`],
  ["a unary operator on a primitive literal", `var x = +"3"; ${DEAD} var r = 1; if (r !== @) throw 1;`],
  [
    "`!` of an object (ToBoolean runs no code)",
    `var x = !{ m: function () { return 1; } }; var r = 1; if (r !== @) throw 1;`,
  ],
  [
    "a later effectful initializer (its call still runs, once, before the read)",
    `${DEAD} var n = 0; function f() { n = n + 1; return 1; } var x = f(); if (n !== @) throw 1;`,
  ],
] as const;

// Programs whose dead-looking binding is kept, so it reaches the refusal its initializer causes.
const KEPT = [
  ["it is used", `${DEAD} if (o.m() !== 1) throw 1;`, CLOSURE],
  ["it is read by `typeof`", `${DEAD} if (typeof o !== "object") throw 1;`, CLOSURE],
  ["a parameter of the same name shadows it", `${DEAD} function f(o) { return o; } var r = f(1);`, CLOSURE],
  ["a local of the same name shadows it", `${DEAD} function f() { var o = 1; return o; } var r = f();`, CLOSURE],
  ["only a nested closure names it", `${DEAD} function f() { return function () { return o; }; } var r = 1;`, CLOSURE],
  [
    "only an unused function names it",
    `${DEAD} function unused() { return o.m(); } var r = 1;`,
    CLOSURE, // (#7354 F2) the method call lowers; the kept closure refuses at `debugger`
  ],
  [
    "a sibling declarator has an effect (`var a = …, b = f();`)",
    "function boom(v) { if (v) throw 7; return 0; } var a = { m: function () { debugger; } }, b = boom(1);",
    CLOSURE,
  ],
  // (#7579) An array literal is the realm's array; one with a spread element still refuses.
  ["its `+` converts an array", `var x = +[...[]]; var r = 1;`, "array literal with a spread element"],
  // (#7689) `+/a/` builds now and traps, unnamed, in the realm's `unavailable` RegExp.prototype rows (its ToPrimitive
  // has no provider yet); a literal the in-module engine does not compile still reaches the named refusal.
  ["its `+` converts a RegExp", `var x = +${ENGINE_REFUSED_REGEXP}; var r = 1;`, "RegExp literal has no provider"],
  ["literal eval source names it", `${DEAD} eval("o");`, CLOSURE],
  ['a string literal spells it (`globalThis["o"]`)', `${DEAD} var s = "o"; if (s !== "o") throw 1;`, CLOSURE],
  [
    "a property name spells it",
    "var m = { f: function () { debugger; } }; var p = { m: 1 }; if (p.m !== 1) throw 1;",
    CLOSURE,
  ],
] as const;

// Kept bindings whose initializer lowers now (`-` of an object or a function value, #7663): the program runs as node's.
// `-{ valueOf }` calls valueOf, so dropping the binding would leave `n` at 0, or return where node throws.
const KEPT_RUNS = [
  [
    "its `-` runs a user valueOf",
    "var n = 0; var x = -({ valueOf: function () { n = 1; return 2; } }); if (n !== @) throw 1;",
  ],
  ["its `-` converts a function", "var x = -function () { return 1; }; var r = 1; if (r !== @) throw 1;"],
  ["its `+` converts an arrow function", "var x = +(() => 1); var r = 1; if (r !== @) throw 1;"],
] as const;
const KEPT_THROW = "var x = -({ valueOf: function () { throw 1; } });";

const COERCE_GLOBAL = "var x = +globalThis; var r = 1;";
// An unknown global property can observe the Script var, so its original closure reaches its named refusal.
const REFLECTS = [
  ["a computed global key", `${DEAD} var k = "p" + "q"; var v = globalThis[k];`, CLOSURE],
  ["Object.keys of the global object", `${DEAD} var c = Object.keys(globalThis).length;`, CLOSURE],
] as const;
// (#7609) Script-level `this` is the realm's sealed global object: enumerating it ends at the run-time abort.
const REFLECT_ABORT = `${DEAD} var c = 0; for (var k in this) { c = c + 1; }`;

// Programs node rejects whose only evidence is in a dead statement (review rounds 1-2).
const THROWS = [
  // Early errors inside the dropped statement (pinned by the unelided program's frontend errors).
  ["a duplicate label", "var g = function () { l: l: ; };"],
  ["a nested duplicate label", "var g = function () { l: { l: ; } };"],
  ["a duplicate constructor", "var g = function () { class C { constructor() {} constructor() {} } };"],
  ["import.meta in a Script", "var g = function () { return import.meta; };"],
  // `+` on a BigInt throws a TypeError (ToNumber).
  ["`+` on a BigInt", "var x = +1n;"],
  ["`+` on a negated BigInt", "var x = +(-1n);"],
  ["`+` on a parenthesized BigInt", "var x = +((1n));"],
  // Declarations of the global object's non-configurable properties.
  ["a strict `var NaN`", '"use strict"; var NaN = 1;'],
  ["a strict `var undefined`", '"use strict"; var undefined = 2;'],
  // `let undefined = 1;`, `const NaN = 1;` (the reviewer's) and `const undefined = 1;` are kept, never elided
  // (see the unit rows below), but the Prepared path then compiles and returns on main and here alike, a
  // GlobalDeclarationInstantiation error it does not model yet (#7445).
  ["`let Infinity`", "let Infinity;"],
  // Ten more of the same two families.
  ["duplicate parameters in strict code", 'var g = function (a, a) { "use strict"; };'],
  ["`yield` as a binding in a generator", "var g = function* () { var yield; };"],
  ["`await` as a binding in an async function", "var g = async function () { var await; };"],
  ["an invalid assignment target", "var g = function () { 1 = 2; };"],
  ["`super` outside a method", "var g = function () { super.x; };"],
  ["`new.target` outside a function", "var g = () => new.target;"],
  ["an octal escape in a strict string", '"use strict"; var g = function () { return "\\07"; };'],
  ["`break` outside a loop", "var g = function () { break; };"],
  ["a strict `var Infinity`", '"use strict"; var Infinity = 1;'],
  ["`delete` of a name in strict code", 'var g = function () { "use strict"; var v; delete v; };'],
  ["an assignment to `arguments` in strict code", 'var g = function () { "use strict"; arguments = 1; };'],
  ["`let` and `var` of one name in a function", "var g = function () { let x; var x; };"],
] as const;

describe("#7354 F0 — dead top-level bindings are dropped before the Prepared path lowers", () => {
  // `@` is the asserted value: 1 is the right answer (returns), 2 the wrong one (throws), both as node.
  it.each([...RUNS, ...KEPT_RUNS])("runs a program beside %s", async (_name, template) => {
    for (const [value, expected] of [
      ["1", "returned"],
      ["2", "threw"],
    ] as const) {
      const source = template.replace("@", value);
      expect(node(source)).toBe(expected);
      expect(await run(source)).toBe(expected);
    }
  });

  it("keeps an effectful initializer's throw after a dropped binding", async () => {
    const boom = "function boom(v) { if (v) throw 7; return 0; }";
    for (const [arg, expected] of [
      ["0", "returned"],
      ["1", "threw"],
    ] as const) {
      const source = `${DEAD} ${boom} var x = boom(${arg});`;
      expect(node(source)).toBe(expected);
      expect(await run(source)).toBe(expected);
    }
  });

  // The gc target stops later, at its number boundary, not at the dropped closure.
  // (#8116) Passed on the gc target, fails on standalone: expected to fail until the gap is closed.
  it.fails("drops the binding on the gc target too (the same gate as the ordinary compile)", async () => {
    const message = await refusal(`${DEAD} var r = 1; if (r !== 1) throw 1;`, "standalone");
    expect(message).toContain("js.number.box is unavailable");
    expect(message).not.toContain(CLOSURE);
  });

  // Each row keeps the dead-looking binding, so it still reaches the refusal its initializer causes.
  it.each(KEPT)("keeps a binding when %s", async (_name, source, message) => {
    expect(await refusal(source)).toContain(message);
  });

  // (#7709) The shim's `print` calls the realm's `console.log`: had the binding been dropped, the call would refuse.
  it("keeps the test262 shim's `print` when it is called", async () => {
    expect(await run(`${SHIM}print("x");`)).toBe("returned");
  });

  it("keeps a binding whose `-` runs a throwing valueOf", async () => {
    expect(node(KEPT_THROW)).toBe("threw");
    expect(await run(KEPT_THROW)).toBe("threw");
  });

  // (#8483) Already fails on main: expected to fail until triaged.
  it.fails("keeps the conversion of the Script global and reaches its sealed receiver in Wasm", async () => {
    const source = COERCE_GLOBAL + " if (x === x) throw 1;";
    expect(node(source)).toBe("returned");
    expect(elideDeadTopLevelBindings(COERCE_GLOBAL, ts.ScriptKind.JS).elided).toEqual(["r"]);
    const frame = await abortsAtRunTime(source, options(), undefined, (body) => vm.runInNewContext(body, {}));
    expect(frame).toContain("unmodelled:%GlobalObject%");
  });

  it("distinguishes an ordinary receiver test from an observable Symbol.hasInstance hook", async () => {
    const ordinary = DEAD + " function C() { if (this instanceof C) this.answer = 7; } var obj = new C(); ";
    for (const [expected, verdict] of [
      [7, "returned"],
      [8, "threw"],
    ] as const) {
      const source = ordinary + `if (obj.answer !== ${expected}) throw 1;`;
      expect(node(source)).toBe(verdict);
      expect(await run(source)).toBe(verdict);
    }
    const custom = `var hidden = 17; var seen = 0;
      function C() { return this instanceof C; }
      Object.defineProperty(C, Symbol.hasInstance, { value: function (v) { seen = v["hid" + "den"]; return true; } });
      if (!C() || seen !== 17) throw 1;`;
    const retained = elideDeadTopLevelBindings(custom, ts.ScriptKind.JS, [], true);
    expect(retained.elided).not.toContain("hidden");
    expect(node(retained.source)).toBe("returned");
    expect(node(custom.replace("seen !== 17", "seen !== 18"))).toBe("threw");
    // (#7737) A sloppy direct call's receiver is the global object now, so the hook is reached. (#7934) `Symbol` is a
    // realm value: the program compiles, and the hook the realm does not honour ends at the run-time abort.
    const script = (body: string) => vm.runInNewContext(body, {});
    await abortsAtRunTime(custom, options(), undefined, script);
    const explicitReceiver = custom.replace("!C()", "!(globalThis instanceof C)");
    expect(node(explicitReceiver)).toBe("returned");
    await abortsAtRunTime(explicitReceiver, options(), undefined, script);
    const indirect = `var hidden=17; function C(){return this instanceof C}
      var symbolsOf=Object["getOwnProperty"+"Symbols"]; var key=symbolsOf(Object.getPrototypeOf(C))[0];
      Object.defineProperty(C,key,{value:function(v){return v["hid"+"den"]===17}});
      if(!C())throw 1;`;
    const shadowed = `var hidden=17; function C(C){return this instanceof C}
      var rhs={ [Symbol.hasInstance](v){return v["hid"+"den"]===17} };
      if(!C(rhs))throw 1;`;
    for (const source of [indirect, shadowed]) {
      const result = elideDeadTopLevelBindings(source, ts.ScriptKind.JS, [], true);
      expect(result.elided).not.toContain("hidden");
      expect(node(source)).toBe("returned");
      expect(node(result.source)).toBe("returned");
      expect(node(source.replace("===17", "===18"))).toBe("threw");
    }
  });

  // Even a lookup which misses can coexist with an unsupported retained initializer.
  it.each(REFLECTS)("refuses %s", async (_name, source, message) => {
    expect(await refusal(source)).toContain(message);
  });

  // (#8117) Already failed on main before the gc target was removed: expected to fail until triaged.
  it.fails("ends for-in over the global object at the run-time abort", () =>
    abortsAtRunTime(REFLECT_ABORT, options(), undefined, (source) => vm.runInNewContext(source, {})),
  );

  // Which bindings are dead is a question of the source, so both backends drop the same ones.
  it("drops the binding on the linear target too", async () => {
    const result = await compile(`${DEAD} var r = 1; if (r !== 1) throw 1;`, {
      ...options(),
      backend: "linear",
      target: "linear",
    } as Test262CompileOptions);
    expect(messages(result)).toEqual([]);
  });

  // The runner matches the observed frontend sources against the job's text, so they are the supplied text.
  it("reports the supplied text, not the elided one, in a frontend failure", async () => {
    const source = `${DEAD} var r = 1; function f(a, a) { "use strict"; }`;
    const result = await compile(source, options());
    expect(messages(result).join("\n")).toContain("Duplicate parameter name 'a' not allowed");
    expect(requiredPreparedFrontendFailure(result)?.sources.map((entry) => entry.text)).toEqual([source]);
  });

  // Both declarations are dead and pure; dropping the pair would compile a program node rejects.
  it.each([["let a = 1; let a = 2;"], ["var a = 1; let a = 2;"], ["let a = 1, a = 2;"]])(
    "keeps the early error of a duplicate lexical declaration: %s",
    async (source) => {
      expect(() => new Function(source)).toThrow(SyntaxError);
      const result = await compile(source, options());
      expect(result.success).toBe(false);
      expect(requiredPreparedFrontendFailure(result)?.phase).toBe("early");
    },
  );

  it("keeps every binding of a graph of several sources (a Script var of one is visible to another)", async () => {
    const result = await compileMulti(
      { "a.js": DEAD, "test.js": "var r = 1; if (r !== 1) throw 1;" },
      "test.js",
      options(),
    );
    expect(result.success).toBe(false);
    expect(messages(result).join("\n")).toContain("module binding o has no exact typed storage");
  });

  // Review round 1: dropping a statement must not drop the only evidence of an error. Each program's dead
  // statement carries an early error, a declaration-time error or a ToNumber TypeError; node throws, and the
  // Prepared path refuses or throws too. The first twelve are the reviewer's.
  // (#8483) Already fails on main: expected to fail until triaged.
  for (const [name, source] of THROWS)
    (name === "`let Infinity`" ? it.fails : it)(`refuses or throws as node does: ${name}`, async () => {
      expect(node(source)).toBe("threw");
      const result = await compile(source, options());
      if (!result.success) return;
      expect(requiredPreparedEmission(result)).toBeDefined();
      // An empty program has no `__module_init`: it returns, which is the wrong answer.
      const init = instantiatePreparedArtifact(result).instance.exports.__module_init as (() => void) | undefined;
      expect(() => init?.()).toThrow(WebAssembly.Exception);
    });
});

// test262 `language/global-code/decl-lex-restricted-global.js` is `negative: phase: runtime`: `let undefined;`
// throws its SyntaxError when the Script starts, so it is not an early error. With the runner's Script goal the
// ordinary compile must still compile it and throw at run time (review round 2: a detector rule made it a
// compile error, which scores compile_error).
it("#7354 F0 leaves `let undefined;` a run-time SyntaxError of the ordinary compile", async () => {
  const result = await ordinaryCompile("let undefined;", {
    allowJs: true,
    fileName: "test.js",
    skipSemanticDiagnostics: true,
    inferModuleStrictArguments: false,
    scriptGoal: true,
  });
  expect(messages(result).filter((message) => message.includes("undefined"))).toEqual([]);
  expect(result.success).toBe(true);
  // Without `deferTopLevelInit` the top-level code is the start function, so instantiation throws.
  await expect(instantiateWithRuntime(result)).rejects.toThrow();
});

// A caller that does not state the goal: `import.meta` is an early error only in a Script, so the statement is
// kept rather than bet on the Module reading (it then refuses where the binding lowers). (#7742) `g` has a home now,
// so the kept closure lowers and refuses at `import.meta` itself; a dropped statement would compile.
it("#7354 F0 keeps a goal-dependent early error when the goal is unstated", async () => {
  const { inferModuleStrictArguments: _m, scriptGoal: _s, ...unstated } = options() as Record<string, unknown>;
  const result = await compile("var g = function () { return import.meta; };", unstated as Test262CompileOptions);
  expect(result.success).toBe(false);
  expect(messages(result).join("\n")).toContain("unsupported expression kind MetaProperty in <module-init>__closure_0");
});

// Review round 3: the early errors that pin a dead binding are walked under the Script and the Module goal
// whatever the options state. Each program's only statement is a dead binding: the legal one is dropped and
// compiles; an illegal one is kept (and refused where it lowers) in every option set whose goal could be the one
// that rejects it. `await 0` in a plain function is rejected under both goals.
const SCRIPT_ONLY = "var g = function () { return import.meta; };";
// (#7763) A trailing `var` lowers now, so the kept body also holds `debugger`, which refuses as LEGAL's would.
const MODULE_ONLY = "var g = function () { var await; debugger; };";
const BOTH = "var g = function () { await 0; };";
const LEGAL = "var g = function () { debugger; };";
/** The runner's options with the goal flags replaced (`undefined` leaves one unstated). */
const goalOptions = (scriptGoal: boolean | undefined, inferModule: boolean | undefined) => {
  const { scriptGoal: _s, inferModuleStrictArguments: _m, ...rest } = options() as Record<string, unknown>;
  return {
    ...rest,
    ...(scriptGoal === undefined ? {} : { scriptGoal }),
    ...(inferModule === undefined ? {} : { inferModuleStrictArguments: inferModule }),
  } as Test262CompileOptions;
};

describe("#7354 F0 — goal-dependent early errors inside a dead binding", () => {
  const combinations = [true, undefined].flatMap((scriptGoal) =>
    [true, false, undefined].map((inferModule) => [scriptGoal, inferModule] as const),
  );

  it.each(combinations)("scriptGoal=%s inferModuleStrictArguments=%s", async (scriptGoal, inferModule) => {
    const compileWith = (source: string) => compile(source, goalOptions(scriptGoal, inferModule));
    // A Script is possible unless only the Module goal is stated; a Module unless the Script goal is.
    const scriptPossible = !(inferModule === true && scriptGoal !== true);
    const modulePossible = scriptGoal !== true;
    expect(node(SCRIPT_ONLY)).toBe("threw");
    if (scriptPossible) expect((await compileWith(SCRIPT_ONLY)).success).toBe(false);
    if (modulePossible) expect((await compileWith(MODULE_ONLY)).success).toBe(false);
    expect((await compileWith(BOTH)).success).toBe(false);
    expect(messages(await compileWith(LEGAL))).toEqual([]);
  });

  // The reviewer's program: `inferModuleStrictArguments: false` alone marks only a Script top level, and the
  // Script-only rules key on `scriptGoal`, so a walk under the given options alone dropped it.
  it.each([true, false])(
    "keeps import.meta under inferModuleStrictArguments:false alone (skipSemantic %s)",
    async (skip) => {
      const result = await compile(SCRIPT_ONLY, {
        ...goalOptions(undefined, false),
        skipSemanticDiagnostics: skip,
      } as Test262CompileOptions);
      expect(result.success).toBe(false);
    },
  );
});

// Review round 4: the elision's detector walks once ran on the real gate's SourceFile, and a Script walk left
// strict-mode answers that the Module-goal gate then read. Under the Module goal (strict) node rejects each.
const MODULE_STRICT = [
  "var l = 010; if (l !== 8) throw 1;",
  "function f(a, a) { return a; } if (f(1, 2) !== 2) throw 1;",
  "var d = '\\07';",
  "var d = function (a, a) { return a; };",
] as const;

describe("#7354 F0 — the elision cannot change the real gate's verdict", () => {
  it.each(MODULE_STRICT.flatMap((source) => [true, false].map((skip) => [source, skip] as const)))(
    "refuses %s under the Module goal (skipSemantic %s)",
    async (source, skip) => {
      const result = await compile(source, {
        ...goalOptions(undefined, true),
        skipSemanticDiagnostics: skip,
      } as Test262CompileOptions);
      expect(result.success).toBe(false);
      expect(requiredPreparedFrontendFailure(result)?.phase).toBeDefined();
    },
  );

  // For every program of this file and every option set, the gate's verdict with the elision equals its verdict
  // without it (the identity in the entry's test seam), except in the intended case: a program the backend refused
  // only because it lowered a dead binding. A frontend verdict (a syntax or early error, or a TypeScript error the
  // presentation refuses) and a success must never change.
  const PROGRAMS = [
    ...RUNS.map(([, template]) => template.replace("@", "1")),
    ...KEPT.map(([, source]) => source),
    ...KEPT_RUNS.map(([, template]) => template.replace("@", "1")),
    `${SHIM}print("x");`,
    KEPT_THROW,
    COERCE_GLOBAL,
    ...REFLECTS.map(([, source]) => source),
    REFLECT_ABORT,
    ...THROWS.map(([, source]) => source),
    "let a = 1; let a = 2;",
    "var a = 1; let a = 2;",
    "let a = 1, a = 2;",
    SCRIPT_ONLY,
    MODULE_ONLY,
    BOTH,
    LEGAL,
    ...MODULE_STRICT,
  ];
  // The third field: node runs the program as a Script under these options (the Module set is not run by node).
  const OPTION_SETS: readonly (readonly [string, Test262CompileOptions, boolean])[] = [
    ["runner (Script, semantic skipped)", options(), true],
    ["unstated goal", goalOptions(undefined, undefined), true],
    ["inferModuleStrictArguments:false alone", goalOptions(undefined, false), true],
    ["Module goal", goalOptions(undefined, true), false],
    ["Script goal, semantic checked", { ...options(), skipSemanticDiagnostics: false } as Test262CompileOptions, true],
  ];
  const identity = ((files: Record<string, string>) => files) as Parameters<typeof compile>[2];
  const frontendRefused = (result: Awaited<ReturnType<typeof compile>>) =>
    requiredPreparedFrontendFailure(result) !== undefined ||
    messages(result).some((message) => message.includes("analyzed frontend errors cannot become prepared artifacts"));

  it.each(OPTION_SETS)(
    "%s",
    async (_name, set, script) => {
      for (const source of PROGRAMS) {
        await yieldToRpc();
        const elided = await compile(source, set);
        const bypassed = await compile(source, set, identity);
        const same =
          elided.success === bypassed.success && messages(elided).join("\n") === messages(bypassed).join("\n");
        if (same) continue;
        const intended = !bypassed.success && !frontendRefused(bypassed) && !frontendRefused(elided);
        expect({ source, elided: messages(elided), bypassed: messages(bypassed), intended }).toMatchObject({
          intended: true,
        });
        // A program the elision lets compile must then answer as node does (round 3: the gate itself never saw
        // the Script-only error, so only node can tell).
        if (!elided.success || !script) continue;
        let ran: "returned" | "threw" | "aborted" = "returned";
        try {
          (instantiatePreparedArtifact(elided).instance.exports.__module_init as (() => void) | undefined)?.();
        } catch (error) {
          if (error instanceof WebAssembly.RuntimeError) ran = "aborted";
          else if (error instanceof WebAssembly.Exception) ran = "threw";
          else throw error;
        }
        // The one program that never answers (its own row above); every other one answers as node does.
        expect({ source, ran }).toEqual({ source, ran: source === REFLECT_ABORT ? "aborted" : node(source) });
      }
    },
    300_000,
  );
});

// The shared pass's own rules (both callers), moved here from tests/issue-3418.test.ts.
describe("#7354 F0 — elideDeadTopLevelBindings purity and declaration rules", () => {
  const elide = (src: string) => elideDeadTopLevelBindings(src, ts.ScriptKind.JS).elided;

  it("preserves reflected Script var properties and dependencies through live aliases", () => {
    for (const expression of [
      'globalThis["p" + "q"]',
      'globalThis.valueOf`x`["p" + "q"]',
      'this["p" + "q"]',
      'Object.keys(globalThis).includes("p" + "q") ? 7 : 0',
      'alias()["p" + "q"]',
    ]) {
      const prefix = expression.startsWith("alias") ? "var alias = () => this;" : "";
      const source = prefix + "var pq = 7; let unused = 11; if ((" + expression + ") !== 7) throw 1;";
      const result = elideDeadTopLevelBindings(source, ts.ScriptKind.JS, [], true);
      expect(result.elided).toEqual(["unused"]);
      expect(node(source)).toBe("returned");
      expect(node(result.source)).toBe("returned");
    }
    const viaGetter = `Object.defineProperty(Object.prototype, "alias", {get:Object.prototype.valueOf});
      var hidden = 17; if (globalThis.alias["hid"+"den"] !== 17) throw 1;`;
    const retained = elideDeadTopLevelBindings(viaGetter, ts.ScriptKind.JS, [], true);
    expect(retained.elided).not.toContain("hidden");
    expect(node(viaGetter)).toBe("returned");
    expect(node(retained.source)).toBe("returned");
    const members = "var unused = 11; function f() { return this.x; } class C { m() { return this.x; } }";
    expect(elideDeadTopLevelBindings(members, ts.ScriptKind.JS, [], true).elided).toEqual(["unused"]);
    const dead = "var pq = 7; var unused = () => Object.keys(globalThis);";
    const scriptVars = (source: string) => elideDeadTopLevelBindings(source, ts.ScriptKind.JS, [], true).elided;
    expect(scriptVars(dead)).toEqual(["pq", "unused"]);
    expect(scriptVars("var pq = 7; var other = 1; if (globalThis.pq !== 7) throw 1;")).toEqual(["other"]);
    expect(elide("var pq = 7; export function keys() { return Object.keys(globalThis); }")).toEqual(["pq"]);
  });

  it("reads one named own key of the global object or installs an accessor on a fresh literal without pinning", () => {
    const scriptVars = (source: string) => elideDeadTopLevelBindings(source, ts.ScriptKind.JS, [], true).elided;
    const named = `var unused = 1; function f() { k = 1; } f();
      if (Object.getOwnPropertyDescriptor(this, "k").value !== 1) throw 1;`;
    const fresh = `var unused = 1; var obj = {}; Object.defineProperty(obj, "p", { get: function () { return 1; } });
      if (obj.p !== 1 || this.x !== undefined) throw 1;`;
    for (const source of [named, fresh]) {
      const result = elideDeadTopLevelBindings(source, ts.ScriptKind.JS, [], true);
      expect(result.elided).toEqual(["unused"]);
      expect(node(source)).toBe("returned");
      expect(node(result.source)).toBe("returned");
    }
    // The key `globalThis` holds the global object itself; `__proto__` may link the literal into its chain.
    expect(scriptVars(named.replace('"k"', '"globalThis"'))).toEqual([]);
    expect(scriptVars(fresh + " var linked = { __proto__: obj }; linked;")).toEqual([]);
  });

  // ToNumeric of an object runs its valueOf/toString and `+` of a BigInt throws; `!` and `void` never run code.
  it("treats `-`/`+`/`~` as pure only on a primitive operand, and `+` not on a BigInt", () => {
    for (const init of [
      "-{ valueOf: function () { throw 1; } }",
      "+[]",
      "~(function () {})",
      "-function () { return 1; }",
      "+globalThis",
      "-/a/",
    ])
      expect(elide(`var x = ${init};\n`)).toEqual([]);
    for (const init of ["+1n", "+(-1n)", "+((1n))", "+~1n"]) expect(elide(`var x = ${init};\n`)).toEqual([]);
    for (const init of ['+"3"', "-(1)", "~~2", "-undefined", "-1n", "~1n", "+-1", "!{ a: function () {} }", "void {}"])
      expect(elide(`var x = ${init};\n`)).toEqual(["x"]);
  });

  // A duplicate lexical declaration is a SyntaxError that dropping both statements would hide.
  it("keeps a name declared twice at top level when either declaration is let/const", () => {
    for (const src of [
      "let a = 1; let a = 2;\n",
      "var a = 1; let a = 2;\n",
      "const a = 1; var a = 2;\n",
      "let a, a;\n",
    ])
      expect(elide(src)).toEqual([]);
    expect(elide("var a = 1; var a = 2;\n")).toEqual(["a", "a"]);
  });

  it("never drops a declaration of a non-configurable global", () => {
    for (const src of ["var undefined = 1;\n", "var NaN;\n", "let Infinity;\n", "const undefined = 1;\n"])
      expect(elide(src)).toEqual([]);
  });

  // The elision's pins come from this detector in runner mode: a function body, also one inside a class static
  // block, is a StatementList whose labels restart.
  it.each([
    ["a function", "var g = function () { l: l: ; };"],
    ["a function in a class static block", "var c = class { static { function f() { l: l: ; } } };"],
  ])("reports a duplicate label inside %s as an early error", (_name, source) => {
    const sf = ts.createSourceFile("test.js", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
    expect(detectEarlyErrors(sf).map((error) => error.message)).toContain("Duplicate label 'l'");
  });

  it("never drops a statement holding a pinned offset", () => {
    const src = "var a = 1;\nvar b = 2;\n";
    expect(elideDeadTopLevelBindings(src, ts.ScriptKind.JS, [src.indexOf("b")]).elided).toEqual(["a"]);
  });
});
