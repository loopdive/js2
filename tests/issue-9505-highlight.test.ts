// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #9505: the pages under /demos/ colour source texts and change nothing in them. */
import { readdirSync, readFileSync } from "node:fs";
import { beforeAll, describe, expect, it, vi } from "vitest";

type Part = string | { readonly className: string; readonly textContent: string };
let highlighted: (text: string, language: string) => Part[];
const textOf = (parts: Part[]): string =>
  parts.map((part) => (typeof part === "string" ? part : part.textContent)).join("");
const marked = (text: string, language: string): string[] =>
  highlighted(text, language).flatMap((part) =>
    typeof part === "string" ? [] : [`${part.className.slice("code-".length)} ${part.textContent}`],
  );

beforeAll(async () => {
  vi.stubGlobal("document", { createElement: () => ({ append() {} }) });
  // @ts-expect-error A script of the website without types.
  ({ highlighted } = await import("../website/public/shared/highlight.js"));
});

describe("#9505 highlighted source texts", () => {
  it.each([
    [
      "ts",
      "return a.of + f(`x${1}`, 0x1f); // if",
      ["keyword return", "call f", "text `x${1}`", "number 0x1f", "comment // if"],
    ],
    ["js", `"it's" /* "a" */ 'b\\'c'`, [`text "it's"`, `comment /* "a" */`, `text 'b\\'c'`]],
    [
      "py",
      `@cached\ndef f(self): # no "text"\n  """a "b" c"""\n  return f"{x}" + 1.5e3`,
      [
        "keyword @cached",
        "keyword def",
        "call f",
        "keyword self",
        `comment # no "text"`,
        `text """a "b" c"""`,
        "keyword return",
        `text f"{x}"`,
        "number 1.5e3",
      ],
    ],
    [
      "wat",
      "(i32.const -1) (local.get $x) ;; end",
      ["keyword i32.const", "number -1", "keyword local.get", "call $x", "comment ;; end"],
    ],
    ["txt", "return 1", []],
  ])("marks the parts of %s", (language, text, parts) => {
    expect(marked(text, language)).toEqual(parts);
    expect(textOf(highlighted(text, language))).toBe(text);
  });

  it("keeps the texts of the programs on the pages", () => {
    const demos = new URL("../website/public/demos/", import.meta.url);
    const files = readdirSync(demos, { recursive: true, encoding: "utf8" }).filter((path) =>
      /(program|accessors)\/[^/]+$/.test(path),
    );
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      const text = readFileSync(new URL(file, demos), "utf8");
      const language = file.slice(file.lastIndexOf(".") + 1);
      expect(textOf(highlighted(text, language))).toBe(text);
      expect(marked(text, language).length).toBeGreaterThan(10);
    }
  });
});
