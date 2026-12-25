// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9549) A program's libraries start in the order they are supplied in, so one can read the global of another.
import { describe, it } from "vitest";
import type { RealmLibrarySupply } from "../src/compiler/realm-library-supply.js";
import { TEST262_REALM_LIBRARIES } from "../scripts/test262-realm-libraries.mjs";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

const library = (name: string, value: string): RealmLibrarySupply => ({
  library: { name, globals: [name] },
  kind: "source",
  text: `Object.defineProperty(globalThis, "${name}", { value: ${value}, writable: true, configurable: true });\nexport {};\n`,
});

const answers = (source: string, out: string, realmLibraries: readonly RealmLibrarySupply[]) =>
  agreesWithNode(source, false, { ...runnerOptions(), realmLibraries }, () => out);

describe("#9549 the libraries of a program", () => {
  it("start in the order they are supplied in, whatever their names", { timeout: 60_000 }, async () => {
    const realmLibraries = [library("Zebra", "7"), library("Ape", "globalThis.Zebra + 1")];
    await answers(`var out = [Zebra, Ape].join();`, "7,8", realmLibraries);
  });

  it("let Intl format the objects of Temporal", { timeout: 240_000 }, async () => {
    const source = `
      var date = new Temporal.PlainDate(2020, 1, 2), format = new Intl.DateTimeFormat("en");
      var out = [format.format(date), format.formatRange(date, new Temporal.PlainDate(2020, 1, 3)),
        new Intl.DateTimeFormat("en", { timeStyle: "medium" }).format(new Temporal.PlainTime(1, 2, 3)),
        new Intl.DurationFormat("en").format("PT1H2M"), format.format(new Date(0))].join("|");`;
    const out = "1/2/2020|1/2/2020 – 1/3/2020|1:02:03 AM|1 hr, 2 min|1/1/1970";
    await answers(source, out, TEST262_REALM_LIBRARIES as RealmLibrarySupply[]);
  });
});
