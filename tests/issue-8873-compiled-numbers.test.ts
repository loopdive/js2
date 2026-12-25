// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8873 — the objects for numbers of `Intl` in a compiled program.
import { it } from "vitest";
import { intlAgreesWithNode } from "./helpers/intl-agreement.js";

const ANSWERS = `
var numbers = [
  [undefined, [0, -0, 1234567.891, 1e21, NaN, -Infinity, 12345678901234567890n, "1.10"]],
  [{ style: "currency", currency: "EUR" }, [-1234567.891, 0.005]],
  [{ style: "currency", currency: "USD", currencySign: "accounting" }, [-3.5]],
  [{ notation: "compact", compactDisplay: "long" }, [1234567, 999]],
  [{ style: "unit", unit: "kilometer-per-hour" }, [16]],
  [{ style: "percent", maximumFractionDigits: 1 }, [0.1234]],
];
for (var i = 0; i < numbers.length; i++) {
  var format = new Intl.NumberFormat("en", numbers[i][0]).format;
  for (var j = 0; j < numbers[i][1].length; j++) parts.push(format(numbers[i][1][j]));
}
parts.push(new Intl.PluralRules("en", { type: "ordinal" }).select(22));
parts.push(new Intl.RelativeTimeFormat("en", { numeric: "auto" }).format(-1, "day"));
parts.push(new Intl.DurationFormat("en", { style: "digital" }).format({ hours: 1, minutes: 2, seconds: 3 }));`;

it(
  "have the answers and the descriptors of node",
  () => intlAgreesWithNode(["DurationFormat", "NumberFormat", "PluralRules", "RelativeTimeFormat"], ANSWERS),
  480_000,
);
