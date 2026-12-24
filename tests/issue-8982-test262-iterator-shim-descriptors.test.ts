// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8982 — the test262 runner's `Iterator` binding has the intrinsic's statics with their descriptors.
import { expect, it } from "vitest";

import { ITERATOR_BINDING_PREAMBLE } from "../scripts/test262-iterator-binding.mjs";
import { preparedLines } from "./helpers/prepared-print-agreement.js";

it("copies a static with the intrinsic's descriptor", async () => {
  const lines = await preparedLines(`${ITERATOR_BINDING_PREAMBLE}
var d = Object.getOwnPropertyDescriptor(Iterator, "concat");
print([typeof d.value, d.writable, d.enumerable, d.configurable].join());
class S extends Iterator {}
print(new S() instanceof Iterator);
print(Iterator.concat([1], [2]).next().value);`);
  expect(lines).toEqual(["function,true,false,true", "true", "1"]);
}, 600_000);
