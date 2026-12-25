// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9118 — `declarationForRole` finds a recipe's declaration in an index. That programs compile to the same bytes is
// `scripts/prepared-byte-identity.mts`'s to show.
import { expect, it } from "vitest";
import { declarationForRole } from "../src/backend/wasmgc/program/native-primitive-boundary-abi.js";

type Declarations = Parameters<typeof declarationForRole>[0]["declarations"];
const row = (...role: string[]) => ({ space: "function", key: role.join(), role }) as unknown as Declarations[number];

it("finds the one declaration of a role, also after the list changed", () => {
  const declarations = [
    row("literal-global", "a", "b"),
    row("literal-global", "a,b"),
    row("literal-global", 'a","b'),
    row("output", "concat"),
  ];
  const [parts, comma, quoted, concat] = declarations;
  expect(declarationForRole({ declarations }, ["output", "concat"])).toBe(concat);
  expect(declarationForRole({ declarations }, ["literal-global", "a", "b"])).toBe(parts);
  expect(declarationForRole({ declarations }, ["literal-global", "a,b"])).toBe(comma);
  expect(declarationForRole({ declarations }, ["literal-global", 'a","b'])).toBe(quoted);
  expect(() => declarationForRole({ declarations }, ["output"])).toThrow(
    'missing/duplicate declaration role ["output"]',
  );
  declarations.push(row("output"), row("output", "concat"));
  expect(declarationForRole({ declarations }, ["output"])).toBe(declarations[4]);
  const frozen = { declarations: Object.freeze(declarations) };
  for (const _ of ["builds the index", "reads it"]) {
    expect(declarationForRole(frozen, ["output"])).toBe(declarations[4]);
    expect(() => declarationForRole(frozen, ["output", "concat"])).toThrow("missing/duplicate");
  }
});
