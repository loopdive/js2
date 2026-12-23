// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #8666: a number vector starts with room for the pushes behind it that surely happen, and a push stores without growing
 * while there is room. The room is invisible: each program answers what the JS engine does, on both backends.
 */
import binaryen from "binaryen";
import { describe, expect, it } from "vitest";
import { checkerOracleOf } from "../src/checker/oracle.js";
import { canonicalCountedPushPlanForLiteral } from "../src/ir/arrays/array-element-lowering.js";
import { leastFixpointOfQuestions } from "../src/ir/analysis/least-fixpoint.js";
import { sourceNumberVectors } from "../src/ir/dynamic/source-number-vectors.js";
import { isHoistedVar } from "../src/ir/functions/function-hoisting.js";
import { preparedOtherWrites } from "../src/ir/modules/module-binding-script-var.js";
import { ts } from "../src/ts-api.js";
import { readBinaryAllFeatures } from "./helpers/binaryen-read.js";
import { describeVectorPrograms, expected, filled, program, runAll } from "./helpers/number-vector-programs.js";

const SUM = "let s = 0; for (let i = 0; i < a.length; i++) s = (s * 3 + a[i]) % 100003; return s * 100 + a.length;";
const SIEVE = `const N = 500; const p = []; for (let i = 0; i < N; i = i + 1) { p.push(1); } p[0] = 0; p[1] = 0;
  for (let i = 2; i * i < N; i = i + 1) if (p[i] === 1) for (let j = i * i; j < N; j = j + i) p[j] = 0;
  let n = 0; for (let i = 0; i < N; i = i + 1) if (p[i] === 1) n = n + 1; return n;`;

/** How many of 600 calls of a function throw, which keep no memory for what they did not push. */
const failing = (body: string): string =>
  `const f = (o) => { const c = 5; ${body} }; let n = 0; for (let k = 0; k < 600; k++) { try { f({}); } catch (e) { n++; } } return n;`;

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
  "an operator that throws, more often than memory has room for": failing(
    `const a = []; let s = 0; for (let i = 0; i < 1000000; i++) { if ("p" in c) s = 1; a.push(i); } return s + a.length;`,
  ),
  "a declarator behind the vector that throws, as often": failing(
    `const a = [], x = o.p.q; for (let i = 0; i < 1000000; i++) a.push(i); return a.length;`,
  ),
  "a callback that throws in front of a read, as often": failing(
    `const b = []; b.push(1); const a = []; if (b.filter((x) => "p" in c).length > 5) b.push(2); for (let i = 0; i < 1000000; i++) a.push(i); return a.length;`,
  ),
  "a callback that throws in front of a push, as often": failing(
    `const b = []; b.push(1); b.push(2); const a = []; b.sort((x, y) => ("p" in c ? x - y : y - x)).push(3); for (let i = 0; i < 1000000; i++) a.push(i); return a.length;`,
  ),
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

const libHost = ts.createCompilerHost({});
const otherFiles = new Map<string, ts.SourceFile | undefined>([
  ["/other.ts", ts.createSourceFile("/other.ts", "const ELSEWHERE = 1;", ts.ScriptTarget.ESNext, true)],
]);

function checked(source: string): { readonly file: ts.SourceFile; readonly checker: ts.TypeChecker } {
  const name = "/room.ts";
  const file = ts.createSourceFile(name, source, ts.ScriptTarget.ESNext, true);
  const getSourceFile: ts.CompilerHost["getSourceFile"] = (asked, options) => {
    if (asked === name) return file;
    if (!otherFiles.has(asked)) otherFiles.set(asked, libHost.getSourceFile(asked, options));
    return otherFiles.get(asked);
  };
  const options: ts.CompilerOptions = { strict: true, target: ts.ScriptTarget.ESNext, lib: ["lib.es2015.d.ts"] };
  return {
    file,
    checker: ts.createProgram([name, "/other.ts"], options, { ...libHost, getSourceFile }).getTypeChecker(),
  };
}

/** The literals of the variables named `a`. */
function literalsOfA(root: ts.Node): readonly ts.ArrayLiteralExpression[] {
  const literals: ts.ArrayLiteralExpression[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node) && node.name.getText() === "a")
      literals.push(node.initializer as ts.ArrayLiteralExpression);
    ts.forEachChild(node, visit);
  };
  visit(root);
  return literals;
}

/** For how many elements the vector `a` of `source` gets room, if it is one. */
function roomIn(source: string): number | undefined {
  const { file, checker } = checked(source);
  const { roomOf } = sourceNumberVectors({
    sourceFiles: [file],
    oracle: checkerOracleOf(checker),
    solved: leastFixpointOfQuestions(),
    carries: () => false,
    otherWrites: (variable) => preparedOtherWrites(checker, variable),
    isHoisted: (declaration) => isHoistedVar(declaration, checker),
  });
  return roomOf(literalsOfA(file)[0]!);
}

/** What stands behind `const a = []`, and how many of its pushes surely happen. */
const COUNTED: Readonly<Record<string, number>> = {
  "for (let i = 0; i < 10; i++) a.push(i);": 10,
  "for (let i = 0; i < 10; i++) { a.push(i); b.push(i); a.push(b.length); }": 20,
  "for (let i = 0; i < 3; i++) for (let j = 0; j < 4; j++) a.push(i * j);": 12,
  "a.push(1); { a.push(2); } if (n) a.push(3); for (let i = 0; i < 10; i++) a.push(4);": 12,
  "for (let i = 0; i < n; i++) a.push(i); a.push(1);": 1,
  "a.push(1); for (let i = 0; i < 10; i++) { a.push(i); o(); }": 1,
  "for (let i = 0; i < 1048577; i++) a.push(i);": 2 ** 20,
  "for (let i = 0; i < 99999; i++) for (let j = 0; j < 99999; j++) a.push(j);": 2 ** 20,
};

/** Each stands behind a push and in front of another, and surely lets the other happen. */
const COMPLETE_NORMALLY: readonly string[] = [
  "",
  "N + M + K;",
  "ANY_TIME;",
  "for (let i = 0, k = 1; i < 3; i++) { let x = i + k; k = -x; k += x * 2 - (i as number); k++; }",
  "let x; x = 1;",
  "while (n > 2 && !(n === 5)) n--;",
  "do n -= 1; while (n % 3 !== 0 || n == 7);",
  "b[0] = n; b.length;",
  "b[0] += 1;",
  "n = b[n] > b.length ? 1 : 2;",
  "if (n < 2) n = 1; else { const x = b[0]; }",
  "const f = () => { return o.p.q; }; function g() { return z; } ;",
  "const c = [1, n, 'x', true]; c === o; o !== z; o ?? z; o, z;",
];

/** Each may throw, run code of the program or leave the loop. */
const MAY_NOT_COMPLETE: readonly string[] = [
  "break;",
  "continue;",
  "return;",
  "throw 1;",
  "o();",
  "new o();",
  "o`x`;",
  "c.push(1);",
  "b.push((o(), 1));",
  "b.forEach(() => { o(); });",
  "-b[(o(), 0)];",
  "-(o(), 1);",
  "'p' in o;",
  "'p' in b;",
  "b.filter(() => 'p' in o).length;",
  "if (b.filter(() => 'p' in o).length > 0) n = 1;",
  "-b.map(() => (o(), 1))[0];",
  "b.map(() => (o(), 1)).push(1);",
  "b.sort(() => (o(), 1)).length;",
  "b.sort(() => (o(), 1)).push(3);",
  "a.sort(() => (o(), 1)).push(3);",
  "1 in (2 as any);",
  "o instanceof o;",
  "z * 1;",
  "1 - z;",
  "big + 1;",
  "sym < 1;",
  "z == 1;",
  "-z;",
  "~sym;",
  "z++;",
  "n += z;",
  "n = -(z as number);",
  "o.p;",
  "const x = o.p;",
  "n ? 1 : o.p;",
  "o[0];",
  "c.length;",
  "c[0];",
  "delete o.p;",
  "`${z}`;",
  "[...z];",
  "const [x] = z;",
  "[n] = z;",
  "({ n } = z);",
  "for (const x of z) ;",
  "for (const x in z) ;",
  "({ [z]: 1 });",
  "class X extends z {}",
  "using x = z;",
  "switch (n) { case 1: }",
  "try { throw 1; } finally { }",
  "undeclared;",
  "ambient;",
  "ELSEWHERE;",
  "CALLS;",
  "LATER;",
];

describe("#8666 room", () => {
  const roomIfRun = (code: string, functionKind = "function") =>
    roomIn(`interface I {} type T = I; const N = 5; let M = N + 1, K = M; declare const ambient: number;
      ${functionKind} run(n: number, o: any, z: any, big: bigint, sym: symbol, c: any[]) {
        while (n) { const b = []; b.push(n); ${code} }
      }
      const CALLS = run(); const LATER = 1; var ANY_TIME = 1;`);
  const roomBehind = (code: string) => roomIfRun(`const a = []; ${code}`);

  it.each(Object.entries(COUNTED))("is for the pushes of %s", (code, pushes) => {
    expect(roomBehind(code)).toBe(pushes);
  });

  it.each(["async function", "function*", "async function*"])("is none in an %s, which keeps no vector", (kind) => {
    expect(roomIfRun("const a = []; a.push(1);", kind)).toBeUndefined();
  });

  it.each(COMPLETE_NORMALLY)("counts on behind %s", (code) => {
    expect(roomBehind(`a.push(1); ${code} a.push(2);`)).toBe(2);
  });

  it.each([
    ["const a = [], x = 1; a.push(1);", 1],
    ["const x = o.p, a = []; a.push(1);", 1],
    ["const a = [], x = o.p; a.push(1);", 0],
    ["const a = [], x = n, y = o.p; a.push(1);", 0],
    ["for (const a = [], x = o.p; n; n--) a.push(1);", 0],
    ["const f = () => { for (var a = [], i = 0; i < 1; i++) o.p; a.push(1); };", undefined],
  ])("asks what is declared with the vector: %s", (code, pushes) => {
    expect(roomIfRun(code)).toBe(pushes);
  });

  it.each(MAY_NOT_COMPLETE)("does not count on behind %s", (code) => {
    expect(roomBehind(`a.push(1); { ${code} } a.push(2);`)).toBe(1);
  });
});

describe("#8666 the canonical loop", () => {
  const LENGTH = 5;
  const HEAD = "const O = {}; const K = 3;\n";
  const NAMES = ["i", "n", "K", "Infinity", "NaN", "undefined", "O"];
  const operators = Array.from(
    { length: ts.SyntaxKind.LastBinaryOperator - ts.SyntaxKind.FirstBinaryOperator + 1 },
    (_, at) => ts.tokenToString(ts.SyntaxKind.FirstBinaryOperator + at),
  );
  const VALUES = [
    ...[
      "1.5",
      "true",
      "+true",
      "+false",
      "(i)",
      "i > 2 ? i : -1",
      "n.p",
      "[i]",
      "`x`",
      "null",
      "a.length",
      "Math.sqrt(i)",
    ],
    ...NAMES.flatMap((name) => ["", "+", "-", "~", "!", "+!"].map((operator) => `${operator}${name}`)),
    ...operators.flatMap((operator) => [
      `i ${operator} 2`,
      `i ${operator} K`,
      `+(i ${operator} n)`,
      `(i ${operator} 3) | 0`,
    ]),
  ];
  const fill = (value: string, at: number): string =>
    `export function f${at}() { const n = 7; const a = []; for (let i = 0; i < ${LENGTH}; i++) a.push(${value}); return a[4]; }\n`;
  const { file, checker } = checked(HEAD + VALUES.map(fill).join(""));
  const isNumber = (value: ts.Expression): boolean =>
    (checker.getTypeAtLocation(value).flags & ts.TypeFlags.NumberLike) !== 0;
  // What the plan of the ordinary pipeline takes, of all the operators there are.
  const accepted = literalsOfA(file).flatMap((literal, at) => {
    const plan = canonicalCountedPushPlanForLiteral(literal, checker);
    return plan && isNumber(plan.pushCall.arguments[0]!) ? [VALUES[at]!] : [];
  });

  it("takes values the rule of the sure pushes does not", () => {
    expect(accepted).toEqual(expect.arrayContaining(["Infinity", "i ** 2", "+(i < n)", "(i > 3) | 0", "+!i", "i * K"]));
    expect(accepted.length).toBeGreaterThan(50);
  });

  it.each(["standalone", "linear"] as const)("has room for each of them on %s", async (target) => {
    const source = HEAD + accepted.map(fill).join("");
    const names = accepted.map((_, at) => `f${at}`);
    const { values, binary } = await runAll(source, names, target);
    expect(Object.fromEntries(values.map((value, at) => [accepted[at], value]))).toEqual(
      Object.fromEntries(names.map((name, at) => [accepted[at], expected(source, name)])),
    );
    expect(binary.includes(GROWS)).toBe(false);
  });
});
