// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9704 — a program that cannot be on the compiled library with Temporal and Intl gets what it reaches of the texts.
import { expect, it } from "vitest";
import { compile } from "../src/test262/test262-prepared-entry.js";
import { runnerOptions } from "./helpers/prepared-node-agreement.js";

/** The names of the libraries that join `program` as text, and the text of Intl's. */
async function joined(program: string) {
  let sources: ReadonlyMap<string, string> = new Map();
  const load = () => {
    throw new Error("the compiled library is not for this program");
  };
  const library = { name: "temporal-intl", globals: ["Temporal", "Intl"], members: [] };
  const options = { ...runnerOptions(), realmLibraries: [{ library, kind: "compiled" as const, load }] };
  await compile(program, options, undefined, undefined, ({ sourcesContent }) => {
    sources = sourcesContent;
    return {
      kind: "presentation-unsupported",
      gaps: [{ field: "graph", code: "stop", detail: "the sources are known" }],
    };
  });
  const names = [...sources.keys()].map((name) => /^<realm-library:\d+:(.*)>\.js$/.exec(name)?.[1]).filter(Boolean);
  return { names, intl: [...sources].find(([name]) => name.includes(":intl>"))?.[1] };
}

it("joins the parts of Intl that the program names, without Temporal", async () => {
  const { names, intl } = await joined('setTimeout(() => new Intl.Collator("en"), 1);');
  expect(names).toEqual(["timers", "intl"]);
  expect(intl).toContain("Collator");
  expect(intl).not.toContain("PluralRules");
});

it("joins both where the program names both", async () => {
  const { names } = await joined("setTimeout(() => [Temporal.Now, Intl.Collator], 1);");
  expect(names).toEqual(["timers", "temporal", "intl"]);
});

it("does not take a program that names neither for one of the library", async () => {
  expect((await joined("setTimeout(() => {}, 1);")).names).toEqual(["timers"]);
});
