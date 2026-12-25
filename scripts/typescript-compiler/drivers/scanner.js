// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// Runs behind TypeScript's own compiled text up to scanner.ts (see ../program.mts): `run(i)` gives the text that is compared.
const INPUTS = [
  "let x: number = 1;",
  "class A<T> extends B { static #p = `a${1 + 2}b${'c'}`; get v() { return this.#p ?? /re[/]g/giu; } }\n// done\n/* multi\nline */ 0x1F 1_000n 1e3 'a\\u{1F600}\\n' ß \\u0061bc",
  '"unterminated\n 0b12 08 `x ${',
  "if (a >>>= b) { c ||= d?.e ?? f; } @dec enum E { A = 1 << 2 } #!x",
  "",
];
function run(i) {
  const s = createScanner(99, /*skipTrivia*/ i % 2 === 0, 0, INPUTS[i], (m, len, a) => {
    out += "!" + m.code + ":" + len + ":" + a + "\n";
  });
  let out = "",
    k;
  while ((k = s.scan()) !== 1)
    out +=
      k +
      " " +
      Debug.formatSyntaxKind(k) +
      " " +
      s.getTokenStart() +
      "-" +
      s.getTokenEnd() +
      " " +
      s.getTokenText() +
      " " +
      s.getTokenValue() +
      " " +
      s.hasPrecedingLineBreak() +
      "\n";
  return out;
}
