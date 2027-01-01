// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// fast-check's connection to Vitest: a test for each property, which fast-check itself tries with many values.
import * as fc from "fast-check";
import { it as plain } from "./vitest.js";

export { fc };
export const it = (...args) => plain(...args);
Object.assign(it, plain, {
  prop: (values, options) => (name, property) => {
    const isNamed = !Array.isArray(values);
    const arbitraries = isNamed ? [fc.record(values)] : values;
    plain(name, () =>
      fc.assert(
        fc.asyncProperty(...arbitraries, async (...args) => property(...args)),
        options,
      ),
    );
  },
});
export { it as test };
