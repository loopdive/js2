// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#6986) `Intl` without a host: never a silent failure at run time. It was a compile error until the compiler brought
// `Intl` along (#9333), so each of these uses answers as the JS engine does.
import { expect, it } from "vitest";
import { exportsOf } from "./helpers/answers-as-node.js";
import { compileApart } from "./helpers/child-compile.js";

const USES = `[
  new Intl.NumberFormat("en-US").format(1234.5),
  new Intl.Collator("de").compare("a", "b"),
  typeof Intl,
  Intl.DateTimeFormat.supportedLocalesOf(["en"]).length,
].join("|")`;

it("#6986 formats, compares and lists its locales without a host", async () => {
  const result = await compileApart(`export function test() { return ${USES}; }`, { prefer: "quick-build" });
  const { test } = await exportsOf(result);
  expect(test!()).toBe(new Function(`return ${USES}`)());
}, 400_000);
