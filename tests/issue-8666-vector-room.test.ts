// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #8666: a number vector starts with room for the pushes behind it that surely happen, and a push stores without growing
 * while there is room. The room is invisible: each program answers what the JS engine does, on both backends.
 */
import binaryen from "binaryen";
import { describe, expect, it } from "vitest";
import { checkerOracleOf } from "../src/checker/oracle.js";
import { surePushes } from "../src/ir/arrays/array-length-proof.js";
import { ts } from "../src/ts-api.js";
import { readBinaryAllFeatures } from "./helpers/binaryen-read.js";
import { describeVectorPrograms, filled, program, runAll } from "./helpers/number-vector-programs.js";

const SUM = "let s = 0; for (let i = 0; i < a.length; i++) s = (s * 3 + a[i]) % 100003; return s * 100 + a.length;";
const SIEVE = `const N = 500; const p = []; for (let i = 0; i < N; i = i + 1) { p.push(1); } p[0] = 0; p[1] = 0;
  for (let i = 2; i * i < N; i = i + 1) if (p[i] === 1) for (let j = i * i; j < N; j = j + i) p[j] = 0;
  let n = 0; for (let i = 0; i < N; i = i + 1) if (p[i] === 1) n = n + 1; return n;`;

/** One loop right behind the vector does nothing but push: its stores need no test. */
const FITS: Record<string, string> = {
  "a vector filled and emptied": `${filled(100)} let n = 0; while (a.length > 0) { a.pop(); n = n + 1; } return n;`,
  "a vector declared in a loop": `let r = 0; for (let k = 0; k < 5; k++) { const a = []; for (let i = 0; i < 20; i++) a.push(i * k); r = r * 7 % 1009 + a[19] + a.length; } return r;`,
};

/** Every push is counted: none of the vectors ever grows. */
const NEVER_GROW: Record<string, string> = {
  "a sieve": SIEVE,
  "three vectors one loop fills": `const N = 7; const a = [], b = [], c = []; for (let i = 0; i < N * N; i++) { a.push(i); b.push(N * N - i); c.push(0); } let s = 0; for (let i = 0; i < 49; i++) s = s * 3 % 1009 + a[i] * b[i] + c[i]; return s;`,
  "a push in nested loops": `const a = []; for (let i = 0; i < 9; i++) { a.push(-1); for (let j = 0; j < 5; j += 2) a.push(i * j); } ${SUM}`,
  "pushes in front of a loop and behind it": `const a = []; a.push(4); for (let i = 0; i < 11; i++) a.push(i); a.push(5); a.push(6); ${SUM}`,
  "pushes through a second name": `const a = []; const b = a; for (let i = 0; i < 9; i++) b.push(i); a.push(7); ${SUM}`,
  "the length read while the vector fills": `const a = []; for (let i = 0; i < 30; i++) a.push(a.length * 2 + i); ${SUM}`,
  "pushes whose answer is used beside pushes that are counted": `const a = []; for (let i = 0; i < 40; i++) a.push(i); a.pop(); a.pop(); const n = a.push(5); let m = 0; m = a.push(6); return n * 100 + m;`,
};

/** A push happens more often than counted, or an element comes in another way. */
const GROW: Record<string, string> = {
  "pushes only a condition decides": `const a = []; for (let i = 0; i < 50; i++) if (i % 3 !== 0) a.push(i); ${SUM}`,
  "a loop with break": `const a = []; for (let i = 0; i < 50; i++) { if (i === 23) break; a.push(i); } ${SUM}`,
  "a loop with continue": `const a = []; for (let i = 0; i < 50; i++) { if (i % 4 === 1) continue; a.push(i); } ${SUM}`,
  "a push behind a loop that did not count them all": `const a = []; let k = 0; while (k < 20) { a.push(k); k++; } a.push(9); ${SUM}`,
  "a push more than there is room for": `${filled(8)} let k = 0; while (k < 3) { a.push(k); k++; } ${SUM}`,
  "a store past the end into the room": `const a = []; a.push(1); a[6] = 2; let n = 0; for (let i = 0; i < a.length; i++) if (a[i]) n++; for (let i = 0; i < 9; i++) a.push(i); const h = a[3] + 1; return n * 100 + a.length + (h === h ? 0.5 : 0);`,
};

/** The loop ends before it has pushed what it would have, or the vector is dropped. */
const LEAVE_EARLY: Record<string, string> = {
  "an exception out of the loop": `let n = 0; const o = {}; const a = []; try { for (let i = 0; i < 100; i++) { if (i === 7) n = n + o.p.q; a.push(i); } } catch (e) { n = 1000; } a.push(3); return n + a.length;`,
  "an exception a function throws": `const f = (o) => { const a = []; let s = 0; for (let i = 0; i < 100; i++) { a.push(i); if (i === 7) s = s + o.p.q; } return s + a.length; }; let n = 0; for (let k = 0; k < 3; k++) { try { f({}); n = n + 1; } catch (e) { n = n * 10 + 5; } } return n;`,
  "a return out of the loop": `const f = (m) => { const a = []; for (let i = 0; i < 100; i++) { if (i === m) return a.length * 10; a.push(i); } return a.length; }; return f(7) * 1000 + f(200);`,
  "a return in front of the loop": `const f = (m) => { const a = []; if (m > 1) return a.length; for (let i = 0; i < 100; i++) a.push(i); return a.length; }; return f(0) * 10 + f(2);`,
  "a continue of the loop around it": `let r = 0; for (let k = 0; k < 4; k++) { const a = []; if (k === 2) continue; for (let i = 0; i < 10; i++) a.push(k); r = r * 10 + a[9] + a.length; } return r;`,
};

describeVectorPrograms("#8666 room for pushes", { ...FITS, ...NEVER_GROW, ...GROW, ...LEAVE_EARLY }, {});

const GROWS = "__ir_vec_elem_set_f64";

/** What `run` answers when the helper that grows a vector traps. */
async function runWithoutGrowth(body: string, target: "standalone" | "linear"): Promise<number> {
  const { binary } = await runAll(program(body), ["run"], target);
  const module = readBinaryAllFeatures(binary);
  binaryen.Function(module.getFunction(GROWS)).setBody(module.unreachable());
  const instance = new WebAssembly.Instance(new WebAssembly.Module(module.emitBinary() as BufferSource), {});
  module.dispose();
  return (instance.exports.run as () => number)();
}

describe.each(["standalone", "linear"] as const)("#8666 allocations on %s", (target) => {
  it.each(Object.entries(NEVER_GROW))("allocates once: %s", async (_, body) => {
    expect(await runWithoutGrowth(body, target)).toBe(new Function(body)());
  });

  it.each(Object.entries(FITS))("never asks for room: %s", async (_, body) => {
    expect((await runAll(program(body), ["run"], target)).binary.includes(GROWS)).toBe(false);
  });

  it("notices a vector that grows", async () => {
    await expect(runWithoutGrowth(GROW["a loop with break"]!, target)).rejects.toThrow(/unreachable/);
  });
});

describe("#8666 limit", () => {
  it("does not fill linear memory with room for loops that fail", async () => {
    const body = `const f = (o) => { const a = []; let s = 0; for (let i = 0; i < 100000000; i++) { if ("p" in o) s = 1; a.push(i); } return s + a.length; };
      let n = 0; for (let k = 0; k < 20; k++) { try { f(5); } catch (e) { n++; } } return n;`;
    expect((await runAll(program(body), ["run"], "linear")).values).toEqual([20]);
  });
});

describe("#8666 sure pushes", () => {
  it.each([
    ["for (let i = 0; i < 10; i++) a.push(i);", 10],
    ["for (let i = 0; i < 10; i++) { a.push(i); b.push(i); a.push(b.length); }", 20],
    ["for (let i = 0; i < 3; i++) for (let j = 0; j < 4; j++) a.push(i * j);", 12],
    ["a.push(1); { a.push(2); } if (n) a.push(3); for (let i = 0; i < 10; i++) a.push(4);", 12],
    ["for (let i = 0; i < 10; i++) { const f = () => { return 1; }; a.push(i); }", 10],
    ["for (let i = 0; i < n; i++) a.push(i); a.push(1);", 1],
    ["a.push(1); n = f(); for (let i = 0; i < 10; i++) a.push(i);", 1],
    ["a.push(1); f`x`; a.push(1);", 1],
    ["a.push(1); new F(); a.push(1);", 1],
    ["for (let i = 0; i < 10; i++) { a.push(i); f(); }", 0],
    ["for (let i = 0; i < 10; i++) { a.push(i); if (n) break; }", 0],
    ["for (let i = 0; i < 10; i++) { a.push(i); if (n) continue; }", 0],
    ["for (let i = 0; i < 10; i++) { a.push(i); if (n) return; }", 0],
    ["for (let i = 0; i < 10; i++) { a.push(i); if (n) throw 1; }", 0],
    ["if (n) return; for (let i = 0; i < 10; i++) a.push(i);", 0],
    ["if (n) break; for (let i = 0; i < 10; i++) a.push(i);", 0],
    ["a.push(1); if (n) continue; for (let i = 0; i < 10; i++) a.push(i);", 1],
    ["for (let i = 0; i < 10; i++) { a.push(b[i]); b.length; }", 10],
    ["for (let i = 0; i < 10; i++) { a.push(n.p); }", 0],
    ["for (let i = 0; i < 10; i++) { a.push(n[i]); }", 0],
    ["for (let i = 0; i < 10; i++) { a.push(undefined.p); }", 0],
    ["b.push(1);", 0],
  ])("counts the pushes of %s", (text, pushes) => {
    const name = "/pushes.ts";
    const source = `function run(n, f, F) { while (n) { const b = []; const a = []; ${text} } }`;
    const file = ts.createSourceFile(name, source, ts.ScriptTarget.ESNext, true);
    const host = {
      ...ts.createCompilerHost({ noLib: true }),
      getSourceFile: (f: string) => (f === name ? file : undefined),
    };
    const oracle = checkerOracleOf(ts.createProgram([name], { noLib: true }, host).getTypeChecker());
    const loop = (file.statements[0] as ts.FunctionDeclaration).body!.statements[0] as ts.WhileStatement;
    const statement = (loop.statement as ts.Block).statements[1] as ts.VariableStatement;
    const allocation = statement.declarationList.declarations[0]!;
    const isReceiver = (receiver: ts.Expression) => ts.isIdentifier(receiver) && receiver.text === "a";
    expect(surePushes({ oracle }, { allocation, isReceiver })).toBe(pushes);
  });
});
