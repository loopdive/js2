// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Packs FormatJS's collation data: 3.6 MB of the root table to about 100 KB. A primary weight becomes its rank, and code
 * points in a row whose weights go up by the same step become one run.
 */
const HAN_START = 0x10000;
const UNASSIGNED_START = 0x60000;
const TRAILING_START = 0x180000;

export const base36 = (values) => values.map((value) => value.toString(36)).join(" ");
const isNormalized = (points) => {
  const text = String.fromCodePoint(...points);
  return text.normalize("NFD") === text;
};
/** A fractional weight with all its bytes. */
function aligned(weight) {
  while (weight > 0 && weight < 0x1000000) weight *= 0x100;
  return weight;
}

/** Every sequence of code points in the trie, with its elements. */
function trieEntries({ rootTrie, rootElements }) {
  const entries = [];
  const visit = (node, points) => {
    if (node.value !== undefined) entries.push({ points, elements: rootElements[node.value] });
    for (const [point, next] of Object.entries(node.next ?? {})) visit(next, [...points, Number(point)]);
  };
  visit(rootTrie, []);
  return entries.filter(({ points }) => isNormalized(points)).sort((a, b) => a.points[0] - b.points[0]);
}

/** The ideograph with a weight of the block of ideographs, by which the characters that look like one are ordered. */
function hanWeight({ hanRanges, hanRanks, hanImplicitStart, hanWeightStep }) {
  const pointByRank = new Map();
  for (const [first, end, offset] of hanRanges)
    for (let point = first; point < end; point++) pointByRank.set(hanRanks[offset + point - first], point);
  return (weight) => {
    const point = pointByRank.get((weight - hanImplicitStart) / hanWeightStep);
    if (point === undefined) throw new Error(`no ideograph has the weight ${weight}`);
    return HAN_START + point + ((point >= 0x4e00 && point <= 0x9fff) || point >> 8 === 0xfa ? 0 : 0x10000);
  };
}

/** The rank of an aligned weight, among those of the table or behind them. */
function rankWeights(root, weights) {
  const { starts, trailing, codes } = root.primaryReordering;
  const sorted = [...new Set(weights)].sort((a, b) => a - b);
  const ranks = new Map(
    sorted.filter((weight) => weight < root.hanImplicitStart).map((weight, rank) => [weight, rank]),
  );
  const behind = sorted.filter((weight) => weight >= trailing);
  behind.forEach((weight, rank) => ranks.set(weight, TRAILING_START + rank));
  const han = hanWeight(root);
  const firstOf = new Map([
    [starts[codes.Hani], HAN_START],
    [starts[codes.unassigned], UNASSIGNED_START],
  ]);
  const rankOf = (weight) => ranks.get(weight) ?? firstOf.get(weight) ?? han(weight);
  const startOf = (weight) => firstOf.get(weight) ?? ranks.get(sorted.find((other) => other >= weight));
  return { rankOf, startOf };
}

export function packRoot(root) {
  const entries = trieEntries(root);
  const elementsOf = ({ elements }) => elements;
  const primaries = [...entries, ...root.rootPrefixEntries].flatMap(elementsOf).map(([primary]) => aligned(primary));
  const resets = Object.entries(root.rootLogicalResets).filter(([name]) => !/implicit/.test(name));
  const numeric = aligned(root.numericOrderingElement[0]);
  const { rankOf, startOf } = rankWeights(root, [...primaries, ...resets.map(([, [w]]) => aligned(w)), numeric]);
  const ranked = ([primary, ...rest]) => [rankOf(aligned(primary)), ...rest];

  const weights = [];
  const kinds = new Map();
  const kindOf = ([, ...rest]) => {
    const key = rest.join();
    if (!kinds.has(key)) kinds.set(key, weights.push(rest) - 1);
    return kinds.get(key);
  };
  const runs = [];
  const mappings = [];
  for (const { points, elements } of entries) {
    const [point] = points;
    if (points.length > 1 || elements.length > 1) {
      mappings.push(`${base36(points)}:${base36(elements.flatMap((e) => [ranked(e)[0], kindOf(e)]))}`);
      continue;
    }
    const [primary] = ranked(elements[0]);
    const kind = kindOf(elements[0]);
    const run = runs.at(-1);
    const step = run && primary - run.primary;
    if (run?.last === point - 1 && run.kind === kind && (run.step === undefined ? step >>> 1 === 0 : step === run.step))
      Object.assign(run, { last: point, primary, step });
    else runs.push({ first: point, last: point, start: primary, primary, kind });
  }
  let next = 0;
  let before = 0;
  const texts = runs.map(({ first, last, start, primary, step, kind }) => {
    const row = [
      first - next,
      start - before,
      kind,
      ...(step === undefined ? [] : [last - first, ...(step ? [step] : [])]),
    ];
    next = last + 1;
    before = primary;
    return base36(row);
  });
  const prefixes = root.rootPrefixEntries.filter(({ codePoints }) => isNormalized(codePoints));
  return {
    order: {
      codes: root.primaryReordering.codes,
      starts: root.primaryReordering.starts.map(startOf),
      resets: Object.fromEntries([
        ...resets.map(([name, element]) => [name, ranked(element)]),
        ["[first implicit]", [HAN_START + 0x4e00, 5, 5, 0, 0]],
        ["[last implicit]", [TRAILING_START - 1, 5, 5, 0, 0]],
      ]),
      numeric: rankOf(numeric),
    },
    weights,
    runs: texts.join(";"),
    mappings: mappings.join(";"),
    prefixes: prefixes.map(({ elements, ...rest }) => ({ ...rest, elements: elements.map(ranked) })),
  };
}

const combiningText = (rows) => rows.map(base36).join(";");
export const packClasses = ({ combiningClasses }) => combiningText(combiningClasses);

export function packDecompositions({ canonicalDecompositionJSON }) {
  let last = 0;
  return combiningText(
    Object.entries(JSON.parse(canonicalDecompositionJSON)).map(([key, points]) => {
      const gap = Number(key) - last;
      last = Number(key);
      return [gap, ...points];
    }),
  );
}

export function packRules(rules) {
  const letters = { primary: "p", secondary: "s", tertiary: "t", quaternary: "q", identical: "i" };
  return rules.map(([kind, first, second, ...context]) => {
    if (kind === "setting") return ["=", first, second];
    if (kind === "reset") return `${second ?? ""}&${first}`;
    const head = letters[first] + second;
    return context.some(Boolean) ? [head, ...context.map((text) => text ?? "")] : head;
  });
}
