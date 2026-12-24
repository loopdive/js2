// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8591 — `using` declarations on the Prepared path. The expected answers are written out from the specification, since
// node 22 does not parse the declaration; node 25 gives the same ones.
import { afterEach, expect, it, vi } from "vitest";
import {
  agreesWithNode,
  preparedOptions,
  refusal,
  runnerOptions,
  runPrepared,
} from "./helpers/prepared-node-agreement.js";
import { prints } from "./helpers/prepared-print-agreement.js";
import { preparedScriptRefusal, TEST262_SCRIPT } from "./helpers/prepared-script-run.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 900_000;

const answers = (body: string, expected: string) => agreesWithNode(body, true, runnerOptions(), () => expected);
/** A log and a resource that writes its name there when it is disposed, as source every program below shares. */
const RESOURCE = `var log = [];
function res(name) { return { name: name, [Symbol.dispose]() { log.push(name + (this.name === name)); } }; }\n`;

it(
  "disposes a block's resources in reverse at its end, for every completion",
  async () =>
    answers(
      `${RESOURCE}{ using a = res("a"), b = res("b"); log.push(a.name + b.name); using none = null; using c = res("c"); }
function f(kind) {
  for (var i = 0; i < 3; i++) {
    using r = res(kind + i);
    if (kind === "return") return log.push("body");
    if (kind === "break") break;
    if (kind === "continue") continue;
    log.push("end");
  }
  return -1;
}
var results = [f("return"), f("break"), f("continue"), f("x")];
function tail() { using t = res("t"); return log.push("tail"); }
function last() { log.push("before"); using t = res("last"); }
results.push(tail(), last());
var out = results.join() + ";" + log.join();`,
      "5,-1,-1,-1,17,;ab,ctrue,btrue,atrue,body,return0true,break0true,continue0true,continue1true,continue2true," +
        "end,x0true,end,x1true,end,x2true,tail,ttrue,before,lasttrue",
    ),
  SLOW,
);

it(
  "throws one error as it is, chains several and disposes what an initializer left",
  async () =>
    answers(
      `${RESOURCE}function bad(e) { return { [Symbol.dispose]() { log.push("bad"); throw e; } }; }
function thrown(f) { try { f(); } catch (e) { return e; } return "none"; }
var one = {}, two = {}, three = {};
var only = thrown(function () { using r = bad(one); });
var body = thrown(function () { using r = res("r"); throw two; });
var chain = thrown(function () { using x = bad(one); using y = bad(two); throw three; });
var init = thrown(function () { using x = res("x"); using y = (function () { throw one; })(); });
var kinds = [1, {}, { [Symbol.dispose]: 1 }].map(function (v) { return thrown(function () { using x = v; }).name; });
var out = [only === one, body === two, chain instanceof SuppressedError, chain.error === one,
  chain.suppressed instanceof SuppressedError, chain.suppressed.error === two, chain.suppressed.suppressed === three,
  init === one].concat(kinds, log).join();`,
      "true,true,true,true,true,true,true,true,TypeError,TypeError,TypeError,bad,rtrue,bad,bad,xtrue",
    ),
  SLOW,
);

it(
  "disposes a loop head's resource after the loop, a for-of head's after each step, and a generator's on return",
  async () =>
    answers(
      `${RESOURCE}for (using h = res("head"), i = null; log.length < 2; ) log.push("step");
for (using x of [res("p"), res("q")]) log.push(x.name);
outer: for (using x of [res("m"), res("n")]) { for (;;) { log.push("in"); continue outer; } }
function* g() { using a = res("g"); yield 1; { using b = res("inner"); yield 2; } yield 3; }
for (var v of g()) { log.push(v); }
for (var w of g()) { log.push(w); if (w === 2) break; }
var it = g(); it.next(); try { it.throw("t"); } catch (e) { log.push(e); }
var out = log.join();`,
      "step,step,headtrue,p,ptrue,q,qtrue,in,mtrue,in,ntrue,1,2,innertrue,3,gtrue,1,2,innertrue,gtrue,gtrue,t",
    ),
  SLOW,
);

it(
  "binds the name in its block, read by closures and disposed as a DisposableStack",
  async () =>
    answers(
      `${RESOURCE}var stack, read;
{ using s = new DisposableStack(); stack = s; s.defer(function () { log.push("deferred"); }); read = function () { return s === stack; }; }
var f = (function () { using g = undefined; { using inner = res("inner"); log.push(inner.name); } return g; })();
{ using h = { [Symbol.dispose]: function () {}, a: 1 }; var kept = h.a; }
var out = [read(), stack.disposed, f, kept].concat(log).join();`,
      "true,true,,1,deferred,inner,innertrue",
    ),
  SLOW,
);

it(
  "keeps a value a generator read inside a try when the variable is written after it",
  async () =>
    answers(
      `var log = [];
function* g() { var a = null; try { a = "x"; yield 1; var t = a; a = "n"; log.push(t, a); a = "y"; log.push(a + (a = "z") + a); } catch (e) {} finally { log.push(t + a); } }
for (var v of g()) log.push(v);
var out = log.join();`,
      "1,x,n,yzz,xz",
    ),
  SLOW,
);

// A disposal calls through the dispatcher, which a program without a function value must bring too.
const VALUELESS = {
  "a function": `function f(v) { using x = v; return 1; }
var t = "none"; try { f({}); } catch (e) { t = e.name; }
if (f(null) !== 1 || t !== "TypeError") throw 1;`,
  "a for-of head": `function f(v) { for (using x of v) {} return 1; } if (f([null]) !== 1) throw 1;`,
  "the script's own code": `var n = 0; { using x = null; n++; } if (n !== 1) throw 1;`,
};
for (const [place, source] of Object.entries(VALUELESS))
  it(
    `declares a resource in ${place} of a program without a function value`,
    async () => expect(await runPrepared(source, runnerOptions())).toBe("returned"),
    SLOW,
  );
it(
  "declares a resource in a function of a module without a function value",
  async () =>
    expect(
      await runPrepared(`export {};\n${VALUELESS["a function"]}`, { ...preparedOptions(), fileName: "test.mjs" }),
    ).toBe("returned"),
  SLOW,
);

it(
  "has the early errors of a lexical declaration",
  async () => {
    const refused = {
      "{ using let = null; }": "'let' is disallowed as a lexically bound name",
      "for (using let of []) {}": "'let' is disallowed as a lexically bound name",
      "try {} catch (e) { using e = null; }": "Cannot redeclare catch variable 'e'",
      "function f(a) { using a = null; }": "Duplicate identifier 'a'",
      "var f = (a) => { using a = null; };": "Duplicate identifier 'a'",
      "for (using x = null;;) { var x = 1; break; }": "Cannot redeclare block-scoped variable 'x'",
      "for (using x of []) { var x = 1; }": "Cannot redeclare block-scoped variable 'x'",
      "for (using x;;) break;": "Using declarations require an initializer",
      "for (using x = null, y;;) break;": "Using declarations require an initializer",
      "for (using {a} = { a: 2 };;) break;": "Using declarations require a binding identifier",
      "for (using {a} of []) ;": "Using declarations require a binding identifier",
    };
    for (const [source, message] of Object.entries(refused))
      expect(await preparedScriptRefusal(source, "test.js", TEST262_SCRIPT)).toContain(message);
  },
  SLOW,
);

// A read before the declaration, or a closure's, names the inner binding.
const SHADOWING: Record<string, readonly [source: string, expected: string]> = {
  "read by a hoisted function": [
    `function f(x) { { using x = null; return String(h()); function h() { return x; } } } var out = f(5);`,
    "null",
  ],
  "read by a closure made before it": [
    `function f(x) { { var g = function () { return x; }; using x = null; return String(g()); } } var out = f(5);`,
    "null",
  ],
  "read by its own initializer": [
    `function f(x) { { using x = x; return "no"; } } var out; try { out = f(null); } catch (e) { out = e.name; }`,
    "ReferenceError",
  ],
  "read by a declarator before it": [
    `function f(x) { { using y = x, x = null; return "no"; } } var out; try { out = f(null); } catch (e) { out = e.name; }`,
    "ReferenceError",
  ],
  "of the script, read before it": [
    `let x = 5; var out = "no"; try { { String(x); using x = null; } } catch (e) { out = e.name; }`,
    "ReferenceError",
  ],
  "of the script's var": [
    `var x = null, out = "no"; try { { using x = x; } } catch (e) { out = e.name; }`,
    "ReferenceError",
  ],
  "of a catch parameter": [
    `var out = "no"; try { try { throw null; } catch (e) { { using e = e; } } } catch (e) { out = e.name; }`,
    "ReferenceError",
  ],
  "inside a loop with a head of that name": [
    `function f() { for (using x = null;;) { using x = x; return "no"; } } var out; try { out = f(); } catch (e) { out = e.name; }`,
    "ReferenceError",
  ],
};
for (const [place, [source, expected]] of Object.entries(SHADOWING))
  it(`binds a name that shadows another, ${place}, at its block's entry`, async () => answers(source, expected), SLOW);
it(
  "refuses a name that shadows another in a loop head, as it does for const",
  async () => {
    const source = `function f() { let x = null; for (using x = x;;) { return "no"; } } f();`;
    for (const program of [source, source.replaceAll("using", "const")])
      expect(await refusal(program, runnerOptions())).toContain(`identifier "x" is not in scope`);
  },
  SLOW,
);
it(
  "binds a for-of head that shadows another name for the body, and throws where the iterable reads the name",
  async () => {
    await answers(
      `function f(x) { for (using x of [null]) { return String(h()); function h() { return x; } } } var out = f(5);`,
      "null",
    );
    await answers(
      `function f(x) { for (using x of x) return "no"; } var out = ""; try { f([null]); } catch (e) { out = e.name; }`,
      "ReferenceError",
    );
  },
  SLOW,
);

it(
  "keeps an async function's resources over its awaits and disposes them however it ends",
  async () =>
    prints(
      `${RESOURCE}var f = async function (k) {
  using a = res("a" + k); log.push("in" + k); var v = await k;
  { using b = res("b" + k); if (v === 1) return "r"; await 0; if (v === 2) throw "t"; }
  log.push("end" + k); return a !== null;
};
var loops = async () => { for (using p of [res("p"), res("q")]) await 0; for (using h = res("h"), i = null;;) { await 1; break; } };
for (let i = 0; i < 3; i++) f(i).then(function (v) { log.push("ok " + v); }, function (e) { log.push("err " + e); });
var all = Promise.resolve(); for (var j = 0; j < 20; j++) all = all.then(function () {});
all.then(function () { print(log.join()); log = []; return loops(); }).then(function () { print(log.join()); });`,
      ["in0,in1,in2,b1true,a1true,b0true,end0,a0true,ok r,b2true,a2true,ok true,err t", "ptrue,qtrue,htrue"],
    ),
  SLOW,
);

it.each([
  ["without a resource", "{"],
  ["beside a resource", "{ using s = new DisposableStack();"],
])(
  "keeps the RegExp methods where the source lists own keys and does not spell Symbol: %s",
  async (_name, block) =>
    prints(
      `Reflect.ownKeys(RegExp.prototype);
${block} print("abc".match(/b/).index); print("a,b".split(/,/).length); print([] instanceof Array); }`,
      ["1", "2", "true"],
    ),
  SLOW,
);
