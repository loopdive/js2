// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// Runs behind TypeScript's own compiled text up to parser.ts (see ../program.mts): `run(i)` gives the text that is compared.
const INPUTS = [
  "let x: number = 1;",
  "import a, { b as c } from 'm';\nexport class A<T extends object> extends B<T> implements I { static #p?: string = `a${1 + 2}b`; constructor(private readonly q = 3) { super(); }\n get v(): T[] { return this.#p ?? /re/g as any; }\n async *gen<U>(x: U, ...r: Array<Map<string, U>>) { for await (const y of x) yield* y; } }",
  "type M<T> = { readonly [K in keyof T]?: T[K] extends infer U ? U : never };\ninterface F { (x: string): void; new (): F; [k: string]: unknown }\ndeclare namespace N.M { enum E { A = 1 << 2, B } }\nfunction f(this: Window, a?: [x: number, y?: string]): asserts a is any { if (a) { switch (1) { case 1: break; default: } } else do { continue; } while (0) try { throw 1 } catch { } finally { } }",
  "let = = 3 ( ; class { foo( } `a${ \n const x = <T,>(y) => y; a ? b : c ? d : e; label: for (;;) {}",
  "/** @param {string} a the a\n * @returns {number} */\nfunction g(a) { return a.length; }",
];
function run(i) {
  const file = createSourceFile(i === 4 ? "a.js" : "a.ts", INPUTS[i], 99, true);
  let out = "";
  const visit = (n, d) => {
    out +=
      " ".repeat(d) +
      Debug.formatSyntaxKind(n.kind) +
      " " +
      n.pos +
      "-" +
      n.end +
      " f" +
      n.flags +
      (n.text !== undefined && n.kind !== 308 ? " " + n.text : "") +
      "\n";
    forEachChild(n, (c) => visit(c, d + 1));
  };
  visit(file, 0);
  for (const e of file.parseDiagnostics) out += e.start + "+" + e.length + " " + e.code + " " + e.messageText + "\n";
  return out;
}
