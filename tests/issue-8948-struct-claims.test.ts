// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8948) What the structs of sealed instances rely on holds while a program runs: in the programs of the analysis, and
// in the Octane benchmarks whose constructors all have fixed fields.
import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { checkStructs } from "./helpers/sealed-claims.js";
import { programsIn } from "./helpers/type-view-programs.js";

const FILES = ["start-up", "methods", "properties", "layouts", "calls", "everyday", "numbers"];

/** The benchmark sources are not part of the repository. `OCTANE_MODULES` names a folder with `<bench>.module.js`. */
const folder = process.env.OCTANE_MODULES ?? ".tmp/octane";

describe("#8948 what the structs rely on", () => {
  it.each(FILES)("holds in the programs of %s.js", (file) => {
    for (const [name, source] of programsIn(file)) {
      if (/\b(import|require|await)\b/.test(source)) continue;
      expect(checkStructs(source).wrong, name).toEqual([]);
    }
  });

  it.for([
    ["richards", 9],
    ["deltablue", 11],
    ["crypto", 9],
  ] as const)("holds in Octane's %s", { timeout: 300_000 }, ([bench, count], { skip }) => {
    const file = `${folder}/${bench}.module.js`;
    if (!existsSync(file)) skip(`${file} is missing`);
    const checked = checkStructs(readFileSync(file, "utf8"), "octane_run(1); octane_teardown();");
    expect(checked.thrown).toBeUndefined();
    expect(checked.wrong).toEqual([]);
    expect(checked.accesses).toBeGreaterThan(100_000);
    expect(checked.structs).toHaveLength(count);
  });
});
