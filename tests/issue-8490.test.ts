// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8490 — each iteration of `for (let i …)` has its own `i` (§14.7.4.4): a closure made in the body keeps the one of its
// round. Each program prints as node does; a closure in the head itself is refused by name.
import { afterEach, expect, it, vi } from "vitest";
import { requiredPreparedAbortBodies } from "../src/test262/test262-prepared-entry.js";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { runnerOptions } from "./helpers/prepared-node-agreement.js";
import { printsAsNode } from "./helpers/prepared-print-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 600_000;
/** Each body is a function `f<n>` of its own, called once, whose answer is printed. */
const functions = (bodies: readonly string[]): string =>
  bodies.map((body, n) => `function f${n}() { ${body} } print(f${n}());`).join("\n");
const agrees = (what: string, ...bodies: readonly string[]) =>
  it(what, async () => printsAsNode(functions(bodies)), SLOW);

agrees(
  "the closure of each round keeps its own copy",
  "const fs = []; for (let i = 0, j = 9; i < j; i++, j--) { fs.push(() => i); } return fs.length + ',' + fs[0]() + ',' + fs[4]();",
  "const fs = []; for (let i = 0; i < 2; i++) for (let j = 0; j < 2; j++) fs.push(() => i + '' + j); return fs.map((g) => g()).join();",
  "const fs = []; for (let i = 0; ; i++) { fs.push(() => i); if (i === 2) break; } return fs[0]() + ',' + fs[2]();",
  "const fs = []; for (let s = ''; s.length < 3; s += 'a') fs.push(() => s); return fs[0]() + '|' + fs[2]();",
  "const fs = []; for (let x; !x; x = 1) fs.push(() => x); return fs[0]();",
  "const fs = []; for (let [i, j] = [0, 3]; i < j; i++) fs.push(() => i + j); return fs[0]() + ',' + fs[2]();",
  "const fs = []; let n = 0; while (n++ < 2) for (let i = n; i < n + 1; i++) fs.push(() => i); return fs[0]() + ',' + fs[1]();",
  "const fs = []; for (let i = 0; i < 2; i++) { function g() { return i; } fs.push(g); } return fs[0]() + ',' + fs[1]();",
  "const fs = []; for (let i = 0; i < 9; i++) { fs.push(() => i); i++; if (i > 4) break; } let r = ''; for (const g of fs) r += g() + ' '; return r;",
  "const fs = []; for (var i = 0; i < 2; i++) fs.push(() => i); return fs[0]() + ',' + fs[1]();",
);

agrees(
  "a write in the body or in a closure reaches the next round, and only that",
  "const fs = []; let r = ''; for (let i = 0; i < 4; i++) { fs.push(() => { i += 100; return i; }); if (i === 3) r = fs[0](); r += ':' + i; } return r + ',' + fs[0]() + ',' + fs[1]();",
  "const fs = []; for (let i = 0, j = 9; i < j; i++, j--) { fs.push(() => i + ',' + j); j -= 1; } let r = ''; for (const g of fs) r += g() + ' '; return r;",
  "let n = 0; for (let i = 0; i < 100; i++) { const stop = () => { i = 100; }; n++; if (n === 3) stop(); } return n;",
  "const fs = []; for (let i = 0; i < 4;) { fs.push(() => i); i += 2; } return fs[0]() + ',' + fs[1]();",
  "let n = 0; for (let i = 0; i < 4;) { const g = () => { i++; }; g(); n++; } return n;",
  "const fs = []; for (let s = ''; s.length < 3; s += 'a') { fs.push(() => s); s += 'b'; } return fs[0]() + '|' + fs[1]();",
  "const fs = []; for (let [i, j] = [0, 5]; i < j; i++) { fs.push(() => i + ',' + j); j--; } let r = ''; for (const g of fs) r += g() + ' '; return r;",
  "const fs = []; for (let i = 0; i < 2; i++) { fs.push(() => i); i += 0.5; } return fs[0]() + ',' + fs[1]();",
  "let g; for (let i = 2147483646; i < 2147483648; i++) { g = () => { i++; return i; }; } return g();",
);

agrees(
  "each way out of a round",
  "const fs = []; o: for (let i = 0; i < 3; i++) { for (let j = 0; j < 3; j++) { fs.push(() => i * 10 + j); if (j === 1) { i += 0; continue o; } } } return fs.map((g) => g()).join();",
  "const fs = []; o: for (let i = 0; i < 6; i++) { for (let j = 0; j < 3; j++) { fs.push(() => i++ * 10 + j); if (j === 1) { i++; continue o; } } } let r = ''; for (const g of fs) r += g() + ' '; return r;",
  "let g; for (let i = 0; i < 3; i++) { try { g = () => ++i; if (i === 1) return 'x'; } finally { i += 5; if (i > 5) return g() + ',' + i; } } return g();",
  "let r = ''; for (let i = 0; i < 9; i++) { const g = () => i; try { continue; } finally { i += 2; r += g() + ' '; } } return r;",
  "let g; try { for (let i = 0; i < 3; i++) { g = () => i; i = 7; throw 1; } } catch (e) { } return g();",
);

agrees(
  "a generator's round, which reads the cell once more before the update",
  "function* g() { for (let i = 0; i < 9; i++) { yield () => { i = 9; }; } } let n = 0; for (const f of g()) { n++; f(); } return n;",
  "function* g() { for (let i = 0; i < 3; i++) { const h = () => { i++; }; h(); yield 1; } } return [...g()].length;",
  "function* g() { for (let i = 0; i < 5; i++) { const h = () => i++; yield h; h(); } } return [...g()].map((f) => f()).join();",
  "function* g() { for (let i = 0, e = 9; i < e; i++) { yield () => { e--; }; } } let n = 0; for (const f of g()) { n++; f(); } return n;",
);

it(
  "an async function's round",
  () =>
    printsAsNode(`(async () => { let log = ""; for (let i = 0; i < 9; i++) { const h = () => { i = 9; }; h(); await 0; log += "x"; } print(log); })();
(async () => { let n = 0; for (let i = 0; i < 6; i++) { const h = () => i++; await h(); n++; } print(n); })();`),
  SLOW,
);

agrees(
  "an accessor and a method",
  "const os = []; for (let i = 0; i < 3; i++) os.push({ get v() { return i; } }); return os[0].v + ',' + os[1].v + ',' + os[2].v;",
  "const os = []; for (let i = 0; i < 4; i++) { const o = { get v() { return i; }, set v(n) { i = n; } }; if (i === 1) o.v = 2; os.push(o); } return os.length + ',' + os[0].v + ',' + os[1].v;",
);

agrees(
  "a method's key, which runs in the round and not in the method",
  "let r = ''; for (let i = 0; i < 4; i++) { const o = { [i++]() { return 1; } }; r += Object.keys(o).join() + i + ';'; } return r;",
  "const fs = []; for (let i = 0; i < 4; i++) { const o = { [i++]() { return 1; } }; fs.push(() => i); } return fs[0]() + ',' + fs[1]();",
);

agrees(
  "a bitwise operator on what a closure over the binding answers",
  "let n = 0; for (let i = 0; i < 3; i++) { const g = () => i; n = (n + g()) | 0; } return n;",
  "let n = 0; for (let i = 0; i < 300; i++) { const g = () => i; n = (n + g()) & 255; } return n;",
  "let n = 1; let k = 1; const g = () => k; k = 2; n = (n + g()) | 0; return n;",
);

it(
  "a bitwise operator in a function nobody calls",
  () =>
    printsAsNode(`function never() { let n = 0; for (let i = 0; i < 3; i++) { const g = () => i; n = (n + g()) | 0; } return n; }
print("hello"); print("again");`),
  SLOW,
);

agrees(
  "reads that a counted loop proves in bounds",
  "const a = [1, 2, 3]; let r = ''; for (let i = 0; i < 3; i++) { const g = () => { i = 10; }; g(); r += a[i]; } return r;",
  "const s = 'abc'; let r = ''; for (let i = 0; i < s.length; i++) { const g = () => { i++; }; g(); r += s.charCodeAt(i); } return r;",
);

it(
  "a loop of the script",
  () =>
    printsAsNode(`var fs = []; for (let i = 0; i < 3; i++) { fs.push(function () { return i; }); i++; } print(fs[0]() + "," + fs[1]());
let n = 0; for (let i = 0; i < 3; i++) { const g = () => { n += i; }; g(); } print(n);`),
  SLOW,
);

/** Compile a script whose functions may end at the run-time abort, and collect what each abort names. */
const refusals = async (script: string): Promise<string[]> => {
  const result = await compileAfterRpc(script, runnerOptions());
  expect(result.success).toBe(true);
  return (requiredPreparedAbortBodies(result) ?? []).map(({ detail }) => detail);
};

it.each([
  [
    "whose expression body shares it",
    "function never() { const f = (a, b = (a = 7)) => (a++, () => a); return f(1); }",
  ],
  ["whose block body shares it", "function never(a, b = (a = 7)) { a++; return () => a + b; }"],
])(
  "refuses a write in the parameter list of a function %s by name, and only that function",
  async (_what, declaration) => {
    expect(await refusals(declaration)).toContainEqual(
      expect.stringContaining('a parameter list writes its parameter "a"'),
    );
    await printsAsNode(`${declaration} print("hello"); print("again");`);
  },
  SLOW,
);

it.each([
  ["the first part", "let g; for (let i = 0, h = () => i; i < 2; i++) { g = h; } return g();"],
  ["the condition", "const fs = []; for (let i = 0; fs.push(() => i), i < 2; i++); return fs[0]() + ',' + fs[1]();"],
  ["the update", "const fs = []; for (let i = 0; i < 2; fs.push(() => i), i++); return fs[0]() + ',' + fs[1]();"],
  [
    "an accessor of the first part",
    "let r; for (let i = 0, o = { get v() { return i; } }; i < 3; i++) r = o.v; return r;",
  ],
  [
    "the first part, beside one in the body,",
    "const fs = []; for (let i = 0, g = () => i; i < 3; i++) { fs.push(() => i); fs.push(g); } return fs.map((q) => q()).join();",
  ],
  [
    "the condition, beside one in the body that writes,",
    "const fs = []; for (let i = 0; fs.push(() => i), i < 3; i++) { fs.push(() => i++); } return fs.map((q) => q()).join();",
  ],
])(
  "refuses a closure in %s of the head by name",
  async (_where, body) => {
    const details = await refusals(functions([body]).replace(/print\((.*)\);$/, "$1;"));
    expect(details).toContainEqual(expect.stringContaining('captures non-local binding "i"'));
  },
  SLOW,
);
