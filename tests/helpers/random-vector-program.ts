// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8537) Random functions that build a vector of numbers, call one to three array methods on it and answer a number
// that depends on every element and every answer.

type Pick = <T>(choices: readonly T[]) => T;

/** Numbers of the loop's counter `i`, without and with NaN. */
const ELEMENTS = ["i", "-i", "i * 0.5 - 3", "(i * 7) % 5", "(i * 37 + 13) % 33", "i % 3 ? i : -0"];
const ODD_ELEMENTS = [...ELEMENTS, "i % 4 ? i : 0 / 0", "i % 5 ? i / 0 : -i"];

const NUMBERS = ["x", "x + i", "x * 2 - i", "-x", "i", "x > 3 ? x : -0", "x * n", "b.length + x", "x / 0"];
const TRUTHS = ["x > 3", "x", "i % 2", "x !== x", "x < i", "x > n", "b.indexOf(x) < 0", "x === -0", "false", "true"];
const STATEMENTS = [
  "n += 1;",
  "n = x > -50 && x < 50 ? (n + x) % 97 : n;",
  "b.push(x);",
  "for (let j = 0; j < 3; j++) { if (j === i) break; n += j; }",
];
/** Each orders every number, NaN too, so that the engine's algorithm does not show. */
const ORDERS = [
  "(x === x ? x : 99) - (y === y ? y : 99)",
  "(y === y ? y : 99) - (x === x ? x : 99)",
  "(x < 3 ? 1 : 0) - (y < 3 ? 1 : 0)",
  "0",
];

/** A finite number that tells every element from every other, NaN and -0 too. */
const code = (e: string): string =>
  `(${e} > -1000 && ${e} < 1000 ? ${e} * 4 + (1 / ${e} < 0 ? 1 : 0) : ${e} > 0 ? 5 : ${e} < 0 ? 6 : 7)`;

function callback(parameters: string, answers: readonly string[], pick: Pick): string {
  const answer = pick(answers);
  const simple = `(${parameters}) => ${answer}`;
  const variables = pick(["", "let k; if (k === undefined) n++; k = x;", "var k = x + 1; if (k > 5) h += 1;"]);
  const body = `${variables} ${pick(STATEMENTS)} if (${pick(TRUTHS)}) return ${pick(answers)}; ${pick(["", ...STATEMENTS])} return ${answer};`;
  // The returns also leave a `try` with its `finally`, and a `for-of` loop.
  const block = pick([
    body,
    body,
    `try { ${body} } finally { n += 2; }`,
    `for (const z of "xy") { if (i > 2 || z === "y") { ${body} } n += 1; } return ${answer};`,
  ]);
  return pick([simple, `(${parameters}) => { ${block} }`, `function (${parameters}) { ${block} }`]);
}

/** Statements that call a method of `v`; an array it answers replaces `v`. */
function step(v: string, next: string, pick: Pick): readonly [statements: string, vector: string] {
  const place = (): string => pick(["0", "2", "-3", "100", "NaN", `${v}.length - 1`, "1.7"]);
  const visit = (answers: readonly string[]): string => callback("x, i", answers, pick);
  const made = (call: string): readonly [string, string] => [`const ${next} = ${v}.${call};`, next];
  // What the method answers has no second name: a vector that is popped has one, or it is a realm array.
  const same = (call: string): readonly [string, string] => pick([[`${v}.${call};`, v], made(`slice().${call}`)]);
  const seen = (value: string): readonly [string, string] => [`h = (h * 31 + ${value}) % 1000003;`, v];
  return pick<() => readonly [string, string]>([
    () => [`const ${next} = ${v}.pop(); h += ${next} === undefined ? 9 : ${code(next)};`, v],
    () => [`${v}.pop(); ${v}.push(n); ${v}.pop();`, v],
    () => seen(`${v}.indexOf(${pick(["3", "-0", "NaN", "n"])}, ${place()})`),
    () => seen(`(${v}.includes(${pick(["3", "0", "NaN"])}) ? 1 : 2)`),
    () => made(`slice(${pick(["", place(), `${place()}, ${place()}`])})`),
    () => same("reverse()"),
    () => same(`fill(${pick(["7", "-0", "n"])}, ${place()}, ${place()})`),
    () => [`${v}.forEach(${visit(["x", "b.push(x)"])});`, v],
    () => made(`map(${visit(NUMBERS)})`),
    () => made(`filter(${visit(TRUTHS)})`),
    () => [`const ${next} = ${v}.find(${visit(TRUTHS)}); h += ${next} === undefined ? 9 : ${code(next)};`, v],
    () => seen(`(${v}.some(${visit(TRUTHS)}) ? 1 : 2)`),
    () => seen(`(${v}.every(${visit(TRUTHS)}) ? 1 : 2)`),
    () => seen(`${v}.reduce((s, x, i) => (s * 3 + (x > -50 && x < 50 ? x % 7 : i)) % 101, n)`),
    // How often a comparison is made is the engine's own.
    () =>
      same(
        `sort(${pick(["", `(x, y) => ${pick(ORDERS)}`, `function (x, y) { const order = ${pick(ORDERS)}; return order; }`])})`,
      ),
  ])();
}

/** The function `name` of `seed`. */
export function randomVectorFunction(name: string, seed: number): string {
  let state = (seed * 2654435761) >>> 0;
  const pick: Pick = (choices) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return choices[(state >>> 8) % choices.length]!;
  };
  const length = pick([0, 1, 2, 3, 5, 8, 16, 17, 33]);
  const elements = pick(pick([ELEMENTS, ODD_ELEMENTS]));
  const statements = [
    "let h = 1; let n = 0; const b = []; b.push(3); const v0 = [];",
    `for (let i = 0; i < ${length}; i++) v0.push(${elements});`,
  ];
  let vector = "v0";
  for (let call = pick([1, 2, 3]), at = 1; at <= call; at++) {
    const [text, made] = step(vector, `v${at}`, pick);
    statements.push(text);
    vector = made;
  }
  for (const made of new Set(["v0", vector, "b"]))
    statements.push(
      `for (let i = 0; i < ${made}.length; i++) { const e = ${made}[i]; h = (h * 31 + ${code("e")}) % 1000003; }`,
    );
  return `export function ${name}() { ${statements.join(" ")} return h * 8 + (n % 8) + v0.length; }\n`;
}
