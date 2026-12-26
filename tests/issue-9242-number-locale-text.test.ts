// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9242) Number.prototype.toLocaleString() rounds to three fraction digits and groups the whole ones. */
import { it } from "vitest";
import { abortsAtRunTime, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { modulesPrintAsNode } from "./helpers/prepared-module-agreement.js";

const TEXTS = `const texts = (...xs) => console.log(xs.map((x) => x.toLocaleString()).join("|"));`;

it.each([
  ["a program that names nothing else of Number", `console.log((1234.5).toLocaleString());`],
  [
    "each length of a group, and signs",
    `${TEXTS} texts(0, -0, 1, 12, 123, 999, 1000, 12345, 123456, 1234567, -999, -1234, NaN, Infinity, -Infinity);`,
  ],
  [
    "fractions, rounded on the shortest digits, with the carry",
    `${TEXTS} texts(0.5, 0.0005, 0.0004999, 1.0005, 1.0015, -0.0001, 999.9994, 999.9995, 999999.9996, 100.1, 0.1 + 0.2);`,
  ],
  [
    "numbers whose text has an exponent",
    `${TEXTS} texts(1e-6, 1e-7, 5e-324, 1e20, 1e21, -1.5e25, Number.MAX_VALUE, 123456789012345680000);`,
  ],
  [
    "20,000 pseudo-random numbers",
    `let seed = 12345, hash = 0;
const random = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
for (let i = 0; i < 20000; i++) {
  const text = ((random() - 0.5) * Math.pow(10, Math.floor(random() * 24) - 6)).toLocaleString();
  for (let j = 0; j < text.length; j++) hash = (hash * 31 + text.charCodeAt(j)) % 1000000007;
}
console.log(String(hash));`,
  ],
  [
    "the locale it writes for, absent options, and an argument that may be undefined",
    `const f = (x, l) => x.toLocaleString(l), locale = "en-US", byDefault = (x, l = "en-US") => x.toLocaleString(l);
console.log((1234.5).toLocaleString(locale) + f(1234.5, "en-US") + byDefault(1e4) + Number.prototype.toLocaleString.call(5e3, "en-US"));
console.log((1234.5).toLocaleString("en-US") + (1234.5).toLocaleString(undefined, undefined) + f(9876.54321));`,
  ],
  [
    "a wrapper and the elements of arrays",
    `console.log([new Number(1234567), [1234, 5678.12345], new Float64Array([1234.5, 1e6])].map((x) => x.toLocaleString()).join(" "));`,
  ],
])("#9242 %s", (_label, entry) => modulesPrintAsNode({ "entry.mjs": entry }), 240_000);

it.each([
  ["another locale", `"de-DE"`],
  ["options", `"en-US", { maximumFractionDigits: 0 }`],
])(
  "#9242 %s is the run-time abort",
  (_label, args) =>
    abortsAtRunTime(
      `var out = (1234.5).toLocaleString(${args});`,
      runnerOptions(),
      "Number.prototype.toLocaleString with a locale or options",
      freshRealmOut,
    ),
  120_000,
);
