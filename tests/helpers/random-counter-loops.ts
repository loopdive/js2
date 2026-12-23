// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8667) Random functions of one or two nests of loops, whose counters start at, move by and stop at constants and
// other counters. Every value a counter has goes into the answer, NaN and -0 too. Many of the steps are wrong ones that
// would run for ever, so all loops share a number of rounds.

type Pick = <T>(choices: readonly T[]) => T;

/** Mostly what an int32 counter does, and now and then something it cannot do. */
const mostly =
  <T>(usual: readonly T[], odd: readonly T[]) =>
  (pick: Pick): T =>
    pick(pick<readonly T[]>([usual, usual, usual, usual, odd]));

/** Where a loop runs: numbers it may start at, and numbers it may stop at on its way up from there. */
const REGIONS = [
  { starts: mostly(["0", "1", "2", "-3", "7"], ["-0", "0.5"]), bounds: mostly(["9", "30", "100"], ["10.5", "-2"]) },
  {
    starts: mostly(["2147483600", "2147483640", "2147000000"], ["2147483646", "2147483648"]),
    bounds: mostly(["2147483641", "2147483645", "2147483646"], ["2147483647", "2147483646.5", "3000000000"]),
  },
  {
    starts: mostly(["-2147483640", "-2147483647", "-2147000000"], ["-2147483648", "-2147483649"]),
    bounds: mostly(["-2147483600", "-2147483641", "0"], ["-2147483639.5"]),
  },
];
/** A relation of the counter to its bound, and the same one from the other side. */
const UPWARDS = [
  ["<", ">"],
  ["<=", ">="],
] as const;
const DOWNWARDS = [
  [">", "<"],
  [">=", "<="],
] as const;
const STEPS = mostly(["1", "1", "2", "3", "7", "5000"], ["1000000000", "0", "0.5", "-1"]);

/** What the number of an outer counter may become. */
const FROM_COUNTER = mostly<(outer: string) => string>(
  [
    (outer) => outer,
    (outer) => outer,
    (outer) => `${outer} * ${outer}`,
    (outer) => `${outer} + 1`,
    (outer) => `40 - ${outer}`,
    (outer) => `${outer} * 3 - 4`,
  ],
  [
    (outer) => `${outer} * -2`,
    (outer) => `${outer} * 0`,
    (outer) => `${outer} / 2`,
    (outer) => `-${outer}`,
    (outer) => `${outer} * 46341`,
    (outer) => `2147483640 + ${outer}`,
    (outer) => `-2147483640 - ${outer}`,
  ],
);

/** A finite number that tells a counter's value from every other, NaN and -0 too. */
const mix = (value: string): string =>
  `h = (h * 31 + (${value} === ${value} ? ${value} % 10007 * 8 + (1 / ${value} < 0 ? 1 : 0) : 7)) % 1000003;`;

/** A loop over `names[0]`, with a loop over each following name inside the one before it. */
function nest(names: readonly string[], outer: readonly string[], declare: string, pick: Pick): string {
  const [counter, ...inner] = names as [string, ...string[]];
  const { starts, bounds } = pick([REGIONS[0]!, ...REGIONS]);
  const number = (constant: (pick: Pick) => string): string =>
    outer.length > 0 && pick([true, false]) ? FROM_COUNTER(pick)(pick(outer)) : constant(pick);
  const isDown = pick([false, false, true]);
  const start = number(isDown ? bounds : starts);
  const bound = number(isDown ? starts : bounds);
  const step = `(${number(STEPS)})`;

  const compared = mostly([counter], [`${counter} * ${counter}`])(pick);
  const [relation, mirrored] = pick<readonly [string, string]>(isDown ? DOWNWARDS : UPWARDS);
  const condition = pick([`${compared} ${relation} ${bound}`, `${bound} ${mirrored} ${compared}`]);
  const sign = isDown ? "-" : "+";
  const move = pick([
    `${counter} = ${counter} ${sign} ${step}`,
    `${counter} ${sign}= ${step}`,
    `${counter}${sign}${sign}`,
  ]);

  const odd = mostly(
    [""],
    [`if (n % 11 === 7) ${counter} = 3;`, `if (n % 13 === 5) ${counter} = ${counter} * 2;`],
  )(pick);
  /** A write that the condition of this loop says nothing about. */
  const other = mostly(
    [""],
    ["m", ...outer].map((name) => `if (n % 3 === 1) ${name} = ${name} + ${step};`),
  )(pick);
  const jump = pick(["", "", `if (${counter} % 5 === 3) continue;`, `if (${counter} % 17 === 9) break;`]);
  const below = inner.length > 0 ? nest(inner, [...outer, counter], declare, pick) : "";
  const body = `if (++n > 200) break; ${mix(counter)}`;
  const behind = mix(counter);
  const head = `${declare} ${counter} = ${start};`;
  return mostly(
    [
      `for (${head} ${condition}; ${move}) { ${body} ${odd} ${other} ${jump} ${below} }`,
      `{ ${head} for (; ${condition}; ${move}) { ${body} ${jump} ${below} ${odd} ${other} } ${behind} }`,
      `{ ${head} while (${condition}) { ${body} ${move}; ${jump} ${below} ${odd} ${other} } ${behind} }`,
    ],
    [`{ ${head} do { ${body} ${below} ${move}; ${jump} } while (${condition}); ${behind} }`],
  )(pick);
}

/** The function `name` of `seed`. */
export function randomCounterFunction(name: string, seed: number): string {
  let state = (seed * 2654435761) >>> 0;
  const pick: Pick = (choices) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return choices[(state >>> 8) % choices.length]!;
  };
  const declare = mostly(["let"], ["var"])(pick);
  const nests = Array.from({ length: pick([1, 2]) }, () =>
    nest(pick([["a"], ["a", "b"], ["a", "b", "c"]]), [], declare, pick),
  );
  return `export function ${name}() { let h = 1; let n = 0; let m = 0; ${nests.join(" ")} ${mix("m")} return h; }\n`;
}
