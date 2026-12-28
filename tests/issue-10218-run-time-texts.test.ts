// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #10218 — `eval` and `Function` with texts that only run time knows: QuickJS in the module runs them.
import { runInNewContext } from "node:vm";
import { beforeAll, describe, expect, it } from "vitest";
import { type CompileOptions, compile, compileMulti, wrapCompiledExports } from "../src/index.js";
import { compiledExports, exportsInNode } from "./helpers/answers-as-node.js";

const PROGRAM = `
  class Point { x; constructor(x) { this.x = x; } double() { return this.x * 2; } }
  const point = new Point(4);
  Object.assign(globalThis, {
    point, Point, list: [3, 1, 2], record: { a: 1 }, names: new Map([["k", 5]]), day: new Date(0), letters: /b/g,
    bytes: new Uint8Array([1, 2, 3]), frozen: Object.freeze({ a: 1 }), key: Symbol("key"),
    call: (f, ...values) => f(...values), fail: () => { throw point; }, counter: 0,
    watched: new Proxy({}, { has: (_, name) => name === "ghost", get: (_, name) => "seen " + String(name) }),
  });
  const answer = (run) => { try { return String(run()); } catch (error) { return "throws " + (error?.name ?? error); } };
  export const globally = (text) => answer(() => (0, eval)(text));
  export const asFunction = (a, text) => answer(() => new Function("a", text)(a));
  export function inFunction(text) {
    let local = 1; const constant = 2; const result = answer(() => eval(text)); return result + " " + local + " " + constant;
  }
  export const receivers = (text) => answer(() => [function () { return eval(text); }, function () { return eval(text); }.bind(5)].map((run) => run()).join());
  class Early extends Point { constructor(text) { const early = eval(text); super(early); } }
  export const beforeSuper = (text) => answer(() => new Early(text).x);
  export const later = () => String(globalThis.isLater);
  export const revoked = (text) => answer(() => { const { proxy, revoke } = Proxy.revocable({}, {}); revoke(); globalThis.revoked = proxy; return (0, eval)(text); });
  export function withArguments(text) { return String(eval(text)); }
  export const asValue = (text) => { const run = [eval, Function]; return run[0](text) + run[1]("return " + text)(); };
  export const constructs = (text) => answer(() => {
    class Made extends Function { isMade() { return true; } }
    const made = new Made("a", text);
    return [Reflect.construct(Function, ["a", text])(7), made(3), made.isMade(), made instanceof Made].join();
  });
  export const callsBack = (text) => answer(() => [3, 1, 2].sort((0, eval)(text)).join());
  export const same = (text) => (0, eval)(text) === point;
  export const instance = (text) => { const Made = (0, eval)(text); const made = new Made(3); return [made instanceof Made, made instanceof Point, made.double()].join(); };
  export const isEvalError = (text) => { try { return eval(text); } catch (error) { return error instanceof EvalError; } };`;

const GLOBALLY = [
  ...[
    "1 + 2",
    "'ä\\ud83d'",
    "2n ** 70n",
    "[1, [2, 3]].flat().join('-')",
    "missing",
    "typeof missing",
    "1 +",
    "undefined",
  ],
  // What the program holds.
  ...[
    "point.x",
    "point.double()",
    "new Point(5).double()",
    "point instanceof Point",
    "record.b = 7; record.b + record.a",
  ],
  ...[
    "Object.keys(record).join()",
    "JSON.stringify({ record, list })",
    "delete record.b",
    "'a' in record",
    "record.toFixed",
  ],
  ...[
    "list.map((n) => n * 2).join()",
    "[...list].sort().join()",
    "list.at(-1)",
    "Array.isArray(list)",
    "list.concat([9]).length",
  ],
  ...[
    "frozen.a = 2; frozen.a",
    "Object.isFrozen(frozen)",
    "key.description",
    "({ [key]: 1 })[key]",
    "call((a, b) => a - b, 5, 3)",
  ],
  ...["try { fail() } catch (error) { error === point }", "fail()", "with (watched) ghost"],
  // Built-in classes are the same on both sides, and so are their objects.
  ...["names instanceof Map", "names.get('k')", "[...names].join()", "new Map(names).size", "names.set('m', 1).size"],
  ...[
    "day instanceof Date",
    "day.getTime()",
    "day.toISOString()",
    "letters.test('abc')",
    "'abcb'.replace(letters, 'x')",
  ],
  ...[
    "bytes instanceof Uint8Array",
    "bytes.join()",
    "bytes.subarray(1).length",
    "Object.prototype.toString.call(list)",
  ],
  // The global object.
  ...[
    "var made = 5; function twice(n) { return n * made; }",
    "made",
    "twice(4)",
    "globalThis.made",
    "this === globalThis",
  ],
  ...["delete globalThis.made", "typeof made", "let hidden = 1", "typeof hidden", "typeof process"],
  // Limits.
  ...[
    "(function deep() { return 1 + deep(); })()",
    "counter",
    "Math.random() < 1",
    "eval('1 + 1')",
    "Function('return 3')()",
  ],
];
const IN_FUNCTION = [
  ...[
    "local + constant",
    "local = 8",
    "constant = 3",
    "var own = 3; own",
    "typeof own",
    "() => local",
    "(() => ++local)()",
  ],
  ...["point.x", "local; 'missing'", "nothing", "arguments.length"],
];

const TARGETS: Record<string, CompileOptions> = {
  "with garbage collection": {},
  "for linear memory": { target: "linear" },
};

for (const [title, options] of Object.entries(TARGETS))
  describe(`#10218 texts that only run time knows, ${title}`, () => {
    let compiled: Awaited<ReturnType<typeof compiledExports>>;
    const node = exportsInNode(PROGRAM);
    beforeAll(async () => {
      compiled = await compiledExports(PROGRAM, { fileName: "entry.js", prefer: "quick-build", ...options });
    }, 180_000);
    const agree = (name: string, ...values: unknown[]) =>
      expect(compiled[name]!(...values)).toEqual(node[name]!(...values));

    // They are in the order of the list: some rely on what an earlier one did.
    it("answers as Node", () => {
      for (const text of GLOBALLY) expect([text, compiled.globally!(text)]).toEqual([text, node.globally!(text)]);
    });
    it("sees the variables of the function around it", () => {
      for (const text of IN_FUNCTION)
        expect([text, compiled.inFunction!(text)]).toEqual([text, node.inFunction!(text)]);
      agree("receivers", "typeof this");
      agree("beforeSuper", "2 + 3");
      agree("withArguments", "arguments.length + arguments[0].length");
    });
    it("runs functions made of texts, and eval as a value", () => {
      agree("asFunction", 5, "return a + point.x");
      agree("asFunction", 5, "return a +");
      agree("asValue", "point.x");
      agree("constructs", "return a * 2");
    });
    it("keeps identity, classes and callbacks", () => {
      agree("same", "point");
      agree("instance", "(class extends Point { double() { return super.double() + 1; } })");
      agree("callsBack", "(a, b) => b - a");
      agree("callsBack", "(a, b) => { throw new RangeError() }");
      agree("revoked", "typeof revoked");
    });
    it("runs what a text leaves for later", async () => {
      agree("globally", "Promise.resolve(1).then(() => { globalThis.isLater = true; }); 0");
      await new Promise((resolve) => setTimeout(resolve, 50));
      agree("later");
    });
    it("frees the program's objects that a text no longer uses", () => {
      agree(
        "globally",
        "var refs = []; for (let i = 0; i < 3000; i++) refs.push(new WeakRef(new Point(i))); refs.length",
      );
      expect(Number(compiled.globally!("refs.filter((ref) => ref.deref()).length"))).toBeLessThan(10);
    });
  });

/** `text` as the program cannot know it while it compiles: each letter is the one after, until the clock is read. */
const shifted = (text: string): string =>
  JSON.stringify([...text].map((letter) => String.fromCharCode(letter.charCodeAt(0) + 1)).join(""));
const SHIFT = `const one = Math.sign(Date.now());
  const run = (text) => [...text].map((letter) => String.fromCharCode(letter.charCodeAt(0) - one)).join("");`;

describe("#10218 scripts, and programs without QuickJS", () => {
  it("runs a sloppy text with the script's variables and leaves its own", async () => {
    const source = `${SHIFT}
      var shared = 1; let lexical = 2;
      function sloppy(first) { eval(run(${shifted("var first = 9; delete first")})); return first + arguments.length; }
      globalThis.report = [eval(run(${shifted("shared = 5; var fresh = lexical + 1; this === globalThis")})), shared, globalThis.fresh,
        sloppy(1), typeof eval(run(${shifted("(function () { return this })()")}))].join();
      if (report !== ${JSON.stringify("true,5,3,10,object")}) throw new Error(report);`;
    runInNewContext(source, {});
    const result = await compile(source, { fileName: "script.js", prefer: "quick-build" });
    expect(result.errors.map(({ message }) => message.split(" (")[0])).toEqual(["The module contains QuickJS"]);
    await WebAssembly.instantiate(result.binary, { env: { __date_now: Date.now } });
  }, 120_000);

  it("throws an EvalError where it may not run texts", async () => {
    const { isEvalError } = await compiledExports(PROGRAM, {
      fileName: "entry.js",
      prefer: "quick-build",
      runtimeEvalProvider: false,
    });
    expect([isEvalError!("1"), isEvalError!(1)]).toEqual([true, 1]);
  }, 120_000);

  it("adds nothing to a program whose texts are known", async () => {
    const known = "export const two = () => { eval; return eval('1 + 1') + new Function('return 1')(); };";
    const [allowed, refused] = await Promise.all(
      [true, false].map((runtimeEvalProvider) => compile(known, { fileName: "entry.js", runtimeEvalProvider })),
    );
    expect(allowed!.errors).toEqual([]);
    expect(allowed!.binary).toEqual(refused!.binary);
  }, 120_000);

  it("runs known texts in a program of modules that may replace eval", async () => {
    const files = {
      "main.js": `import { replace as store } from "./other.js";
        export const run = (n) => { let sum = 1; eval("sum += n"); return sum; };
        export const replace = (n) => store("ev", n);`,
      "other.js": "export const replace = (start, n) => { globalThis[start + 'al'] = () => n; };",
    };
    const options: CompileOptions = { allowJs: true, prefer: "quick-build", runtimeEvalProvider: false };
    const result = await compileMulti(files, "main.js", options);
    const { instance } = await WebAssembly.instantiate(result.binary, {});
    const { run, replace } = wrapCompiledExports(result, instance) as Record<string, (n: number) => unknown>;
    const before = run!(4);
    replace!(0);
    expect([before, run!(4)]).toEqual([5, 1]);
  }, 120_000);
});
