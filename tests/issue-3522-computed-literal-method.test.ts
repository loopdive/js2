// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { describe, expect, it } from "vitest";
import { literalComputedInstanceMethodKey } from "../src/ir/classes/class-method-names.js";
import { ts } from "../src/ts-api.js";
import { itAnswersAsNode } from "./helpers/answers-as-node.js";

const POSITIVE = `class Tagged {
  constructor() {}
  ["tagged"](n: number): number { return n + 2; }
  ["other"](n: number): number { return n + 7; }
}
export function run(): number {
  const value = new Tagged();
  return value.tagged(3) * 10 + value.other(4);
}
`;

function sourceClassMethods(source: string): readonly ts.MethodDeclaration[] {
  const file = ts.createSourceFile("computed-method-helper.ts", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const declaration = file.statements.find(ts.isClassDeclaration);
  expect(declaration).toBeDefined();
  return declaration!.members.filter(ts.isMethodDeclaration);
}

describe("#3522 W1-D literal computed instance-method names", () => {
  it("decodes only direct string-literal names and rejects unsupported sibling shapes", () => {
    expect(sourceClassMethods(POSITIVE).map(literalComputedInstanceMethodKey)).toEqual(["tagged", "other"]);
    expect(
      sourceClassMethods(`class Tagged { ["ta" + "gged"](): number { return 1; } }`).map(
        literalComputedInstanceMethodKey,
      ),
    ).toEqual([undefined]);
    expect(
      sourceClassMethods(`const key = "tagged"; class Tagged { [key](): number { return 1; } }`).map(
        literalComputedInstanceMethodKey,
      ),
    ).toEqual([undefined]);
    expect(
      sourceClassMethods(`class Tagged { ["tagged"](): number { return 1; } ["tagged"](): number { return 2; } }`).map(
        literalComputedInstanceMethodKey,
      ),
    ).toEqual([undefined, undefined]);
    expect(
      sourceClassMethods(`class Tagged { ["init"](): number { return 1; } }`).map(literalComputedInstanceMethodKey),
    ).toEqual([undefined]);
    expect(
      sourceClassMethods(`class Tagged { [1](): number { return 1; } }`).map(literalComputedInstanceMethodKey),
    ).toEqual([undefined]);
    expect(
      sourceClassMethods("class Tagged { [`tagged`](): number { return 1; } }").map(literalComputedInstanceMethodKey),
    ).toEqual([undefined]);
    expect(
      sourceClassMethods(`class Tagged { static ["tagged"](): number { return 1; } }`).map(
        literalComputedInstanceMethodKey,
      ),
    ).toEqual([undefined]);
    expect(
      sourceClassMethods(`class Tagged { #private(): number { return 1; } ["tagged"](): number { return 2; } }`).map(
        literalComputedInstanceMethodKey,
      ),
    ).toEqual([undefined, undefined]);
    expect(
      sourceClassMethods(`class Tagged { value: number = 1; ["tagged"](): number { return 2; } }`).map(
        literalComputedInstanceMethodKey,
      ),
    ).toEqual([undefined]);
    expect(
      sourceClassMethods(`class Tagged extends Base { ["tagged"](): number { return 1; } }`).map(
        literalComputedInstanceMethodKey,
      ),
    ).toEqual([undefined]);
    expect(
      sourceClassMethods(`class Tagged { ["tagged"](n: any): number { return 1; } }`).map(
        literalComputedInstanceMethodKey,
      ),
    ).toEqual([undefined]);
  });
});

describe("#3522 W1-D literal computed instance-method names", () => {
  itAnswersAsNode([
    [
      "positive",
      `class Tagged {
  constructor() {}
  ["tagged"](n: number): number { return n + 2; }
  ["other"](n: number): number { return n + 7; }
}
export function run(): number {
  const value = new Tagged();
  return value.tagged(3) * 10 + value.other(4);
}`,
      { run: [] },
    ],
    [
      "single literal",
      `class Greeter { ["value"](): number { return 42; } }
export function test(): number { const greeter = new Greeter(); return greeter.value(); }`,
      { test: [] },
    ],
    [
      "dynamic key",
      `const key = "tagged";
class Tagged { [key](n: number): number { return n + 2; } }
export function run(): number { return new Tagged().tagged(3); }`,
      { run: [] },
    ],
    [
      "effectful key",
      `function key(): string { return "tagged"; }
class Tagged { [key()](n: number): number { return n + 2; } }
export function run(): number { return new Tagged().tagged(3); }`,
      { run: [] },
    ],
    [
      "unsupported signature",
      `class Tagged { ["tagged"](n: any): any { return n; } }
export function run(): number { return new Tagged().tagged(3); }`,
      { run: [] },
    ],
    [
      "mixed with dynamic",
      `const key = "tagged";
class Tagged {
  plain(n: number): number { return n + 1; }
  [key](n: number): number { return n + 2; }
}
export function run(): number { return new Tagged().plain(3) + new Tagged().tagged(3); }`,
      { run: [] },
    ],
  ]);
});
