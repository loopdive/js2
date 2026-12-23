// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #8382: an element index whose range is proven is computed in i32, and an element that surely exists is read and
 * stored unchecked. Each program runs against the same source in the JS engine. The shape tests count conversions and
 * bounds tests in the loop that matters; the second table holds indices no proof may cover.
 */
import binaryen from "binaryen";
import { describe, expect, it } from "vitest";
import { compilePreparedBenchmark, typedEntryProgram } from "../src/benchmarks/prepared-compile.js";
import { ts } from "../src/ts-api.js";
import { checkerOracleOf } from "../src/checker/oracle.js";
import { int32ExactRange } from "../src/ir/analysis/static-numeric-range.js";
import { yieldToRpc } from "./helpers/prepared-compile-after-rpc.js";
import { watFunction } from "./helpers/wat-functions.js";

async function build(body: string) {
  await yieldToRpc();
  const source = `export function run() { ${body} }`;
  const result = await compilePreparedBenchmark(typedEntryProgram(source, [{ name: "run", arity: 0 }]), {
    target: "standalone",
  });
  if (!result.ok) throw new Error(result.error);
  const exports = new WebAssembly.Instance(new WebAssembly.Module(result.binary as BufferSource), {}).exports as Record<
    string,
    () => number
  >;
  exports.__module_init?.();
  return { value: exports.run!(), binary: result.binary };
}

const FILL = "const a = []; for (let i = 0; i < 16; i++) a.push(i * 3 + 1);";

const PROVEN: Record<string, string> = {
  "a row and a column": `${FILL} let s = 0; for (let i = 0; i < 4; i++) for (let k = 0; k < 4; k++) s = s * 3 % 1009 + a[i * 4 + k]; return s;`,
  "a counter that runs down": `${FILL} let s = 0; for (let i = 0; i < 16; i++) s = s * 3 % 1009 + a[15 - i]; return s;`,
  "a remainder": `${FILL} let s = 0; for (let i = 0; i < 40; i++) s = s * 3 % 1009 + a[i % 16]; return s;`,
  "steps that wrap and come back": `${FILL} let s = 0; for (let i = 0; i < 16; i++) s = s * 3 % 1009 + a[i * 65536 * 65536 * 0 + i]; return s;`,
  "stores and compound stores": `${FILL} for (let i = 0; i < 16; i++) a[i] = a[15 - i] + i; for (let i = 0; i < 16; i++) a[i] += i; for (let i = 1; i < 16; i++) a[i]++; let s = 0; for (let i = 0; i < 16; i++) s = s * 3 % 1009 + a[i]; return s;`,
  "a stored value that changes another name": `${FILL} let n = 0; for (let i = 0; i < 16; i++) a[i] = (n = n + 1); return a[15] * 100 + n;`,
  "a var counter in index arithmetic, read after its loop": `${FILL} for (var v = 0; v < 4; v++) a[v * 2] = 100; let s = 0; for (var w = 0; w < 4; w++) s = s * 3 + a[w * 4 + 1]; return s * 100 + v * 10 + w;`,
  "an index with a type assertion": `${FILL} let s = 0; for (let i = 0; i < 4; i++) s = s * 3 + a[(i as number) * 4 + (1 satisfies number)]; return s;`,
  "a remainder whose left side leaves int32": `${FILL} let s = 0; for (let i = 0; i < 9; i++) s = s * 3 % 1009 + a[i * 65536 * 65537 % 16]; return s;`,
  "a chain of constants": `${FILL} const c0 = 1; ${Array.from({ length: 40 }, (_, k) => `const c${k + 1} = c${k} + c${k} - c${k};`).join(" ")} return a[c40] * 1;`,
  "a comparison with a length": `const a = []; let n = 0; while (a.length < 20) { a.push(1); n++; } while (a.length < 20.5) a.push(2); return n * 100 + (a.length < 3000000000 ? a.length : 0);`,
  "a comparison in a function without locals": `return [7][0] % true === 0 ? 1 : 2;`,
  "a counter read after its loop": `${FILL} let s = 0; for (var k = 0; k < 16; k++) s += a[k]; return s * 100 + k;`,
};

const UNPROVEN: Record<string, string> = {
  "below zero": `${FILL} const x = a[0 - 1] * 2; let s = 0; for (let i = 0; i < 4; i++) { const y = a[i - 2] * 2; if (y === y) s = s * 10 + y; } return x === x ? -1 : s;`,
  "past the end": `${FILL} let n = 0; for (let i = 0; i < 20; i++) { const y = a[i] * 2; if (y !== y) n++; } return n;`,
  "past the int32 range": `${FILL} let n = 0; for (let i = 0; i < 3; i++) { const y = a[i * 65536 * 65536] * 2; if (y !== y) n++; } return n;`,
  "past the safe integers": `${FILL} let n = 0; for (let i = 0; i < 3; i++) { const y = a[i * 94906267 * 94906267 + 1] * 2; if (y !== y) n++; } return n;`,
  "another array of the name in a sibling block": `const b = []; const c = []; { const x = b; x.length; } { const x = c; x.push(1); x.push(2); } b[1] = 7; return b.length * 10 + c.length;`,
  "a fraction": `${FILL} let n = 0; for (let i = 0; i < 6; i++) { const y = a[i / 2] * 2; if (y !== y) n++; } return n;`,
  "an element that is not there yet": `const a = []; let n = 0; for (let i = 0; i < 4; i++) { const y = a[i] * 2; if (y !== y) n++; a.push(i); } return n * 10 + a[3] * 1;`,
};

describe("#8382 integer element index", () => {
  it.each(Object.entries({ ...PROVEN, ...UNPROVEN }))("computes what JS computes for %s", async (_, body) => {
    // One program asserts a type, which the JS engine does not read.
    const js = ts.transpile(`function run() { ${body} }`, { target: ts.ScriptTarget.ESNext });
    expect((await build(body)).value).toBe(new Function(`${js} return run();`)());
  });

  it.each([
    ["i++", (counter: string) => `${counter}++`],
    ["i = i + 1", (counter: string) => `${counter} = ${counter} + 1`],
  ])("leaves no conversion and no bounds test in the inner matrix loop that steps by %s", async (_, step) => {
    const matrix = `const N = 8; const a = []; const b = []; for (let i = 0; i < N * N; ${step("i")}) { a.push(i); b.push(N - i); } let t = 0; for (let i = 0; i < N; ${step("i")}) for (let j = 0; j < N; ${step("j")}) { let sum = 0; for (let k = 0; k < N; ${step("k")}) sum = sum + a[i * N + k] * b[k * N + j]; t = t + sum; } return t;`;
    const { value, binary } = await build(matrix);
    expect(value).toBe(new Function(matrix)());
    const module = binaryen.readBinary(binary);
    // Everything after the last loop's head: the inner loop, and what follows it in `run`.
    const inner = watFunction(module.emitText(), "run").split("(loop ").at(-1)!;
    module.dispose();
    expect(inner).toContain("array.get");
    expect(inner).not.toMatch(/f64\.convert_i32|f64\.lt|i32\.trunc|i32\.lt_u|i32\.ge_u/);
  });

  it.each([
    ["i * 4 + 3", true],
    ["i * 65536 * 65536 * 0 + i", true],
    ["i * 65536 * 65536", false],
    ["i * 94906267 * 94906267 - i * 94906267 * 94906267", false],
    ["3000000000 - 2999999999", false],
    ["i / 2", false],
    ["n + 1", false],
  ])("answers whether i32 arithmetic computes %s", (text, exact) => {
    const name = "/exact.ts";
    const source = `declare const n: number; for (let i = 0; i < 9; i++) (${text});`;
    const file = ts.createSourceFile(name, source, ts.ScriptTarget.ESNext, true);
    const host = {
      ...ts.createCompilerHost({ noLib: true }),
      getSourceFile: (f: string) => (f === name ? file : undefined),
    };
    const checker = ts.createProgram([name], { noLib: true }, host).getTypeChecker();
    const loop = file.statements[1] as ts.ForStatement;
    const expression = ((loop.statement as ts.ExpressionStatement).expression as ts.ParenthesizedExpression).expression;
    expect(int32ExactRange({ oracle: checkerOracleOf(checker) }, expression) !== undefined).toBe(exact);
  });
});
