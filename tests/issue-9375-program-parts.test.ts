// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { expect, it } from "vitest";
import { ts } from "../src/ts-api.js";
import { markLibrarySource, perPart } from "../src/ir/realm-library/program-parts.js";

const source = (name: string) => ts.createSourceFile(name, "x;", ts.ScriptTarget.Latest, true);

for (const separate of [false, true]) {
  it(`prepares binding facts on first use and only for the queried part (library: ${separate})`, () => {
    const entry = source("entry.js");
    const dep = source("dep.js");
    const library = source("library.js");
    markLibrarySource(library, { name: "library", globals: [], members: [] });
    const program = separate ? [entry, dep, library] : [entry, dep];
    const prepared: string[][] = [];
    const query = perPart(program, (part) => {
      prepared.push(part.map((file) => file.fileName));
      return (node) => [part[0]!.fileName, node.getSourceFile().fileName];
    });
    expect(prepared).toEqual([]);
    expect(query(dep.statements[0]!)).toEqual(["entry.js", "dep.js"]);
    expect(query(entry.statements[0]!)).toEqual(["entry.js", "entry.js"]);
    expect(prepared).toEqual([["entry.js", "dep.js"]]);
    if (separate) {
      expect(query(library.statements[0]!)).toEqual(["library.js", "library.js"]);
      expect(query(library)).toEqual(["library.js", "library.js"]);
      expect(prepared).toEqual([["entry.js", "dep.js"], ["library.js"]]);
    }
  });
}
