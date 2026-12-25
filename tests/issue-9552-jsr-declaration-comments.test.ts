// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { withoutComments } from "../scripts/lib/declaration-comments.mjs";

it("#9552 removes the comments of a declaration file and keeps its types", () => {
  const text = `// Licence
import { B } from './b.js';
/** What it is. */
export interface A extends B {
    /** The name. */
    readonly name: "/* text */" | undefined; // a remark
}
`;
  expect(withoutComments("a.d.ts", text)).toBe(`import { B } from './b.js';
export interface A extends B {
    readonly name: "/* text */" | undefined;
}
`);
});

it("#9552 keeps a file whose comments name other files", () => {
  const text = `/// <reference types="node" />\n/** Reads. */\nexport declare function read(): Buffer;\n`;
  expect(withoutComments("a.d.ts", text)).toBe(text);
});
