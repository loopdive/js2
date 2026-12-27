// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { allAnswersWith } from "./helpers/both-answers.js";

it("#7106 a getter that hands out a private method, and one of a named class", async () => {
  const { js2, node } = await allAnswersWith(
    { skipSemanticDiagnostics: true },
    `
      let callCount = 0;
      const C = class {
        #method({ x: y } = { x: 23 }) { callCount = callCount + y; }
        get method() { return this.#method; }
      };
      class D { get method() { return 1; } }
      export function called() { new C().method(); return callCount; }
      export function named() { return new D().method; }
    `,
  );
  expect(js2).toEqual(node);
});
