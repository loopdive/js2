// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9549) A program's libraries start in the order they are supplied in, so Intl finds the global Temporal.
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import type { RealmLibrarySupply } from "../src/compiler/realm-library-supply.js";
import { TEST262_REALM_LIBRARIES } from "../scripts/test262-realm-libraries.mjs";
import { linkedIntlLibrary } from "./helpers/intl-library.js";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

const library = (name: string, value: string): RealmLibrarySupply => ({
  library: { name, globals: [name], members: [] },
  kind: "source",
  text: `Object.defineProperty(globalThis, "${name}", { value: ${value}, writable: true, configurable: true });\nexport {};\n`,
});

const answers = (source: string, out: string, realmLibraries: readonly RealmLibrarySupply[]) =>
  agreesWithNode(source, false, { ...runnerOptions(), realmLibraries }, () => out);

describe("#9549 the libraries of a program", () => {
  it("start in the order they are supplied in, whatever their names", { timeout: 60_000 }, () =>
    answers(`var out = [Zebra, Ape].join();`, "7,8", [library("Zebra", "7"), library("Ape", "globalThis.Zebra + 1")]),
  );

  it("let Intl format an object of Temporal", { timeout: 240_000 }, () =>
    answers(
      `var out = new Intl.DurationFormat("en").format(Temporal.Duration.from({ hours: 1, minutes: 2 }));`,
      "1 hr, 2 min",
      TEST262_REALM_LIBRARIES as RealmLibrarySupply[],
    ),
  );

  it("DurationFormat reads the text of a duration in a program without Temporal", () => {
    const duration = `new Intl.DurationFormat("en").format("PT1H2M")`;
    const context = { Temporal: undefined };
    expect(runInNewContext(`${linkedIntlLibrary()}\n${duration}`, context)).toBe("1 hr, 2 min");
  });
});
