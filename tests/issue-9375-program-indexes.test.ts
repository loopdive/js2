// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { expect, it } from "vitest";
import { ts } from "../src/ts-api.js";
import { createModuleExports } from "../src/ir/modules/module-export-resolution.js";
import { ownerAt, preparedIrProgramOwners } from "../src/ir/program/owner.js";
import { sourceInput, sourcePacket, startupFiles } from "./helpers/typed-program-fixtures.js";

it("matches reachability from nontrivial cycles for all three-module graphs, including duplicate edges", () => {
  const { checker } = sourceInput();
  const files = [0, 1, 2].map((n) => ts.createSourceFile(n + ".ts", "export {};", ts.ScriptTarget.Latest, true));
  for (let mask = 0; mask < 512; mask++) {
    const edges = files.map((_, i) => files.map((_, j) => Boolean(mask & (1 << (3 * i + j)))));
    const imports = new Map(
      files.map((file, i) => {
        const row = files.filter((_, j) => edges[i]![j]);
        return [file, [...row, ...row]];
      }),
    );
    const plan = createModuleExports(checker, files, imports);
    const paths = edges.map((row, i) => row.map((edge, j) => edge && i !== j));
    for (const k of paths.keys())
      for (const row of paths) for (const j of paths.keys()) row[j] ||= row[k]! && paths[k]![j]!;
    const early = files.map((_, i) => paths.some((row, j) => row[j] && row[i]));
    expect(files.map(plan.mayRunBeforeItsImports)).toEqual(early);
    expect(files.map(plan.importsMayReadEarly)).toEqual(early.map((value, i) => value || edges[i]![i]));
  }
});

it("resolves terminal owners to the right file regardless of inventory order", () => {
  const { source } = sourcePacket(startupFiles, true);
  const { inventory } = source;
  const owner = preparedIrProgramOwners(source);
  expect(inventory.sources).toHaveLength(2);
  for (const unit of inventory.terminalUnits) {
    expect(owner(unit.id)).toEqual(ownerAt(inventory, unit.id, unit));
  }
  const missing = preparedIrProgramOwners({ ...source, inventory: { ...inventory, sources: [] } });
  expect(missing(inventory.terminalUnits[0]!.id)).toBeUndefined();
});
