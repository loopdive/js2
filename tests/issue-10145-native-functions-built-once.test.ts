// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #10145: a native test program is linked with the functions that clang built for an earlier one.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { translateModule } from "../src/native/module-to-llvm.js";
import { runObserved } from "../src/native/observed-program.js";
import { withSharedFunctions } from "../src/native/shared-functions.js";
import { observable, outcome } from "./helpers/observed-outcome.js";

let folder: string;
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "js2-10145-"));
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));

const SORTS = `console.log([3, 1, 2].sort().join());`;
const MORE = `class A { constructor() { this.x = 1; } } var state = 5; function f() { return ++state; }`;

describe.skipIf(process.platform === "darwin")("#10145 functions that clang builds once", () => {
  it("give each program what V8 gives", { timeout: 120_000 }, async () => {
    for (const source of [
      SORTS,
      `${MORE} f(); console.log([3, 1, 2].sort().join(), new A().x, state);`,
      `console.log([5, 4].sort().join()); throw new TypeError("no");`,
      // Shares little with the ones before, so its functions replace theirs.
      `${MORE} console.log(JSON.stringify({ a: [f()] }), /b+/.exec("abbc")[0], new Map([[1, 2]]).size);`,
      SORTS,
    ]) {
      const { binary, exports } = await observable(source);
      expect(outcome(runObserved(binary, { folder, least: 0 }))).toEqual(outcome(exports));
    }
  });

  it("leave clang the few that differ", { timeout: 120_000 }, async () => {
    let builds = 0;
    const ownFunctions = async (source: string): Promise<number> => {
      const module = translateModule((await observable(source)).binary, { names: ["__module_init"] });
      const { text } = withSharedFunctions(module, { folder, least: 0 }, (_text, object) => {
        builds += 1;
        writeFileSync(object, "");
      });
      return text.match(/^define hidden /gm)?.length ?? 0;
    };
    expect(await ownFunctions(SORTS)).toBe(0);
    expect(await ownFunctions(SORTS.replace("3", "4"))).toBeLessThan(5);
    expect(builds).toBe(1);
  });
});
