// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #4618: classes and captured variables of the same name in different functions stay apart.

import { describe, expect, it } from "vitest";
import { bothAnswers } from "./helpers/both-answers.js";

const HELPERS = `
const invoke = (callback: any) => callback();
const kept: any[] = [];
const construct = (Ctor: any) => new Ctor().value();
`;

/** The answer of the program's `test`, which is also Node's. */
async function run(source: string): Promise<unknown> {
  const { js2, node } = await bothAnswers(HELPERS + source, "test");
  expect(js2).toEqual(node);
  return js2;
}

describe("#4618 late class/capture owners stay lexical", () => {
  it("does not reuse an earlier same-named class when a callback is compiled later", async () => {
    expect(
      await run(`
        export function test(): any {
          class Foo { value(): string { return "outer"; } }
          const callback = () => {
            class Foo { value(): string { return "callback"; } }
            return new Foo().value();
          };
          return invoke(callback);
        }
      `),
    ).toBe("callback");
  });

  it("does not reuse a foreign same-named boxed capture global", async () => {
    expect(
      await run(`
        export function test(): any {
          const first = () => {
            let shared: any;
            const retained = () => shared;
            kept.push(retained);
            shared = { value: "A" };
            class Box { read(): string { return shared.value; } }
            return new Box().read();
          };
          const second = () => {
            let shared: any;
            const retained = () => shared;
            kept.push(retained);
            shared = { value: "B" };
            class Box { read(): string { return shared.value; } }
            return new Box().read();
          };
          return String(invoke(first)) +
            String(invoke(second));
        }
      `),
    ).toBe("AB");
  });

  it("resolves a declared class before a foreign same-named capture", async () => {
    expect(
      await run(`
        export function test(): any {
          const retained = () => {
            class Foo { value(): string { return "foreign"; } }
            class Outer { value(): string { return new Foo().value(); } }
            return new Outer().value();
          };
          kept.push(retained);
          class Foo { value(): string { return "local"; } }
          return construct(Foo);
        }
      `),
    ).toBe("local");
  });
});
