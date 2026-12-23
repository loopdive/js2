// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8665) Random functions that read and store elements of number vectors at, around and beyond their ends, in loops and
// callbacks that also push, pop and leave early. They keep to what a vector can do, so that few of the arrays are the
// realm's (`dynamic/source-number-vectors.ts`), and to one declaration of each name.

type Pick = <T>(choices: readonly T[]) => T;

/** `V` stands for the vector a statement is about, `W` for the other one, `i` for the counter around it. */
const PLACES = ["i", "i", "i", "i + 1", "i - 1", "i + 2", "i * 2", "i % 3", "0", "5", "40"];
const ODD_PLACES = ["V.length - 1", "V.length - -1", "W.length - 1", "-1", "i / 2", "2147483647", "4294967294"];
/** No loop runs to a length that its body raises for ever. */
const GROW = "if (V.length < 50) V.push(i);";
const VALUES = ["i", "i * 0.5 - 3", "h % 7", "-i", "i % 4 ? i : 0 / 0", "7"];

/**
 * The heads of loops, and where their bodies can store: a store at an index without a bound makes a realm array, and so
 * does a sum with a length, but no difference.
 */
const HEADS = [
  { head: "let i = 0; i < V.length; i++", stores: ["i", "9"] },
  { head: "let i = 0; i < V.length; i++", stores: ["i", "9"] },
  { head: "let i = 2; i < V.length; i += 3", stores: ["i"] },
  { head: "let i = 0; V.length > i; ++i", stores: ["i"] },
  { head: "let i = 60; i < V.length; i += 1000", stores: ["i"] },
  { head: "let i = 0; i <= V.length; i++", stores: ["0", "9"] },
  { head: "let i = 0; i < V.length + 3; i++", stores: ["0", "9"] },
  { head: "let i = V.length - 1; i >= 0; i--", stores: ["0", "9"] },
  { head: "let i = V.length - -1; i > -2; i--", stores: ["0", "9"] },
  { head: "let i = 0; i < 7; i++", stores: ["i", "i + 1", "i * 2", "i % 3"] },
  { head: "let i = 1; i < 20; i += 4", stores: ["i", "i + 1", "i * 2", "i % 3"] },
];

/** A counter that starts at a length has no type where it is declared inside of another loop. */
const INNER_HEADS = HEADS.filter(({ head }) => !head.includes("= V"));

const read = (place: string): string => `n = V[${place}] + 1; h = (h * 31 + (n === n ? n : 3)) % 1000003;`;

/** The function `name` of `seed`. */
export function randomBoundsFunction(name: string, seed: number): string {
  let state = (seed * 2654435761) >>> 0;
  const pick: Pick = (choices) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return choices[(state >>> 8) % choices.length]!;
  };
  const some = (one: () => string): string => Array.from({ length: pick([1, 2, 3]) }, one).join(" ");
  /** Either only pushes and pops change a vector, or stores do too: then it may have gaps, which no callback can visit. */
  const pops = { a: pick([true, false]), b: pick([true, false]) };
  type Vector = keyof typeof pops;
  const gapless = (["a", "b"] as const).filter((vector) => pops[vector]);
  const other = (vector: Vector): Vector => (vector === "a" ? "b" : "a");
  const about = (vector: Vector, text: string): string => text.replaceAll("V", vector).replaceAll("W", other(vector));

  const change = (vector: Vector, stores: readonly string[]): string =>
    about(
      vector,
      pops[vector]
        ? pick(["V.pop();", GROW])
        : pick([`V[${pick(stores)}] = ${pick(VALUES)};`, `V[${pick(stores)}] += ${pick(VALUES)};`, GROW]),
    );
  const reading = (vector: Vector): string =>
    about(
      vector,
      pick([
        read(pick(PLACES)),
        read(pick([...PLACES, ...ODD_PLACES])),
        `if (V[${pick(PLACES)}] > 2) h += 5;`,
        `if (h % 5 === 0) { ${pick(["break;", "continue;", "h++;"])} }`,
      ]),
    );
  /** The body of a loop up to the length of `vector`: only there its counter is a place to store at. */
  const statement = (vector: Vector, stores: readonly string[]): string => {
    const [subject, places] = pick([true, false]) ? [vector, stores] : [other(vector), ["0", "9"]];
    if (!pops[subject] && pick([1, 2, 3, 4]) === 1)
      return about(subject, `V[${pick(places)}] = W[${pick(PLACES)}] + 1;`);
    return pick([true, false]) ? change(subject, places) : reading(subject);
  };
  /** An access at the counter of a loop that leaves the length alone: there the loop can prove that it has an element. */
  const atCounter = (vector: Vector, stores: readonly string[]): string =>
    about(
      vector,
      !pops[vector] && stores.includes("i") && pick([true, false])
        ? pick([`V[i] = ${pick(VALUES)};`, `V[i] += ${pick(VALUES)};`])
        : pick([read("i"), "if (V[i] > 2) h += 5;"]),
    );
  const loop = (counter: string, heads: typeof HEADS, inner: () => string): string => {
    const vector = pick(["a", "b"] as const);
    const { head, stores } = pick(heads);
    const visits = pick([true, false]);
    const body = visits
      ? some(() => pick([() => atCounter(vector, stores), () => reading(vector)])())
      : some(() => (pick([1, 2, 3, 4]) === 1 ? inner() : statement(vector, stores)));
    return `for (${about(vector, head)}) { ${body} }`.replace(/\bi\b/g, counter);
  };
  /** An element that a callback reads has no type, and then no array of the program is a vector: it reads only its own. */
  const callback = (at: string): string => {
    const vector = pick(gapless);
    const body = some(() =>
      pick([
        () => change(other(vector), ["0", "9"]),
        () => "if (x > 2) h += 5;",
        () => "if (h % 5 === 0) return;",
        () => `for (let j = 0; j < 9; j++) ${pops[other(vector)] ? "W.pop();" : "W[j] = i;"}`,
      ])(),
    );
    const visit = pick([
      `V.forEach((x, i) => { ${body} });`,
      "h += V.reduce((s, x, i) => (s + (x > i ? 1 : 2)) % 97, 0);",
      `const c = V.${pick(["map((x, i) => x + i)", "slice(1, 4)", "filter((x) => x > 1)"])};
       for (let i = 0; i < c.length; i++) { n = c[i] + c[i + 1]; h += n === n ? 1 : 2; }`,
    ]);
    return about(vector, visit).replace(/\b[ijcx]\b/g, (index) => `${index}${at}`);
  };

  const filled = (vector: Vector): string => {
    const store =
      pops[vector] || pick([true, false]) ? `${vector}.push(${pick(VALUES)})` : `${vector}[i] = ${pick(VALUES)}`;
    return `const ${vector} = []; for (let i = 0; i < ${pick([1, 2, 5, 8, 17])}; i++) ${store};`;
  };
  const digest = (vector: Vector): string =>
    `for (let i = 0; i < V.length; i++) { ${read("i")} }`.replaceAll("V", vector);
  const parts = Array.from({ length: pick([2, 3, 4]) }, (_, at) =>
    gapless.length > 0 && pick([1, 2, 3]) === 1
      ? callback(`${at}`)
      : loop(`i${at}`, HEADS, () => loop(`j${at}`, INNER_HEADS, () => "")),
  );
  if (pick([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]) === 1) parts.push(`a.length = ${pick([0, 3, 30])};`);
  const body = ["let h = 1; let n = 0;", filled("a"), filled("b"), ...parts, digest("a"), digest("b")];
  return `export function ${name}() { ${body.join(" ")} return h * 64 + a.length + b.length * 8; }\n`;
}
