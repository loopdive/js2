// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9988) js2's own program has the files, their order and the syntax errors of TypeScript's.
import { describe, expect, it } from "vitest";
import { getLibSourceFile } from "../src/checker/index.js";
import { sourceProgram, type SourceProgram } from "../src/checker/source-program.js";
import { forEachChild, ts } from "../src/ts-api.js";
import { createProgram } from "../src/type-checker.js";

type Files = Readonly<Record<string, string>>;

const OPTIONS: ts.CompilerOptions = {
  allowJs: true,
  target: ts.ScriptTarget.ES2022,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
};

function hostOf(files: Files): ts.CompilerHost {
  const parsed = new Map<string, ts.SourceFile>();
  return {
    getSourceFile(name, version) {
      const text = files[name];
      if (text === undefined) return getLibSourceFile(name, version);
      if (!parsed.has(name)) parsed.set(name, ts.createSourceFile(name, text, version, true));
      return parsed.get(name);
    },
    getDefaultLibFileName: () => "lib.no-host.d.ts",
    writeFile: () => {},
    getCurrentDirectory: () => "",
    getCanonicalFileName: (name) => name,
    useCaseSensitiveFileNames: () => true,
    getNewLine: () => "\n",
    fileExists: (name) => name in files,
    readFile: (name) => files[name],
    resolveModuleNameLiterals: (specifiers) =>
      specifiers.map(({ text }) => {
        const resolvedFileName = Object.keys(files).find((name) => name.startsWith(`${text.replace("./", "")}.`));
        const extension = resolvedFileName?.slice(resolvedFileName.lastIndexOf("."));
        return { resolvedModule: resolvedFileName ? { resolvedFileName, extension: extension! } : undefined };
      }),
  };
}

const describeProgram = (program: SourceProgram) => ({
  files: program
    .getSourceFiles()
    .map((file) => [
      file.fileName,
      ts.isExternalModule(file),
      file.impliedNodeFormat,
      program.isSourceFileDefaultLibrary(file),
    ]),
  errors: program.getSyntacticDiagnostics().map((error) => {
    const at = ({ file, start, length, code, category, messageText }: ts.DiagnosticRelatedInformation) =>
      `${file?.fileName}:${start}+${length} ${category} ${code} ${ts.flattenDiagnosticMessageText(messageText, "\n")}`;
    return [at(error), ...(error.relatedInformation ?? []).map(at)];
  }),
});

function expectSame(files: Files, options = OPTIONS): ReturnType<typeof describeProgram> {
  const roots = Object.keys(files);
  const own = describeProgram(sourceProgram(roots, options, hostOf(files)));
  expect(own).toEqual(describeProgram(createProgram(roots, options, hostOf(files))));
  return own;
}

describe("the files of a program", () => {
  it.each<[string, Files]>([
    [
      "imports before their importer, however they are written",
      {
        "main.js": `import "./a"; export * from "./b"; const c = require("./c"); /** @type {import("./d").D} */ let d; import("./e"); import("./" + d);`,
        ...Object.fromEntries(["e", "d", "c", "b", "a"].map((name) => [`${name}.js`, `export const ${name} = 1;`])),
      },
    ],
    [
      "a cycle",
      { "main.js": `import "./a";`, "a.js": `import "./b";`, "b.js": `import "./main"; import "./missing";` },
    ],
    [
      "TypeScript's own ways to import",
      {
        "main.ts": `import a = require("./a"); let b: import("./b").B; declare module "x" { export * from "./c"; } import type { d } from "./d"; import("./e");`,
        ...Object.fromEntries(["e", "d", "c", "b", "a"].map((name) => [`${name}.ts`, `export const ${name} = 1;`])),
      },
    ],
    [
      "references",
      {
        "src/main.ts": `/// <reference path="../types/b.d.ts" />\n/// <reference path="./c" />\n/// <reference lib="es2015.core" />\n/// <reference lib="none" />\nlet a = 1;`,
        "types/b.d.ts": "declare let b: number;",
        "src/c.ts": "let c = 1;",
      },
    ],
    [
      "references without an extension, and out of the root",
      {
        "main.ts": `/// <reference path="./c" />\n/// <reference path="./d" />\n/// <reference path="../../e.ts" />\nlet a = 1;`,
        "c.d.ts": "declare let c: 1;",
        "d.js": "var d = 1;",
        "e.ts": "let e = 1;",
      },
    ],
    ...[`declare module "x" { `, `module "x" { `, `declare module "x" { module "y" { `].flatMap((start) =>
      ["a.ts", "a.d.ts"].map((name): [string, Files] => [
        `${start}in ${name}`,
        {
          [name]: `${start}export * from "./c"; export * from "d"; ${"}".repeat(start.split("{").length - 1)}`,
          "c.ts": "export const c = 1;",
          "d.ts": "export const d = 1;",
        },
      ]),
    ),
    ["names without anything before the dot", { "main.js": "1;", ".ts": "1;", ".js": "1;" }],
    [
      "no default library in declarations",
      { "a.ts": "1;", "b.d.ts": `/// <reference no-default-lib="true"/>\ndeclare let b: 1;` },
    ],
    ["no default library", { "a.ts": "1;", "main.ts": `/// <reference no-default-lib="true"/>\nlet a = 1;` }],
    [
      "modules and scripts by extension and by package.json",
      {
        "a.mjs": "1;",
        "b.cjs": "1;",
        "app/node_modules/p/c.js": "1;",
        "app/node_modules/p/package.json": `{ "type": "module" }`,
        "app/node_modules/q/d.js": "1;",
      },
    ],
    ["files that hold no code", { "main.js": "1;", "data.json": "{}", "notes.md": "#" }],
  ])("%s", (_name, files) => {
    expect(expectSame(files).files.length).toBeGreaterThan(1);
  });

  it("imports the functions that JSX calls", () => {
    const files = {
      "a.ts": "let a = 1;",
      "b.js": "1;",
      "main.tsx": `import "./b"; export const c = <div/>;`,
      "own.tsx": `/** @jsxImportSource own */ export const c = <div/>;`,
      "react/jsx-runtime.ts": "export const jsx = 1;",
      "own/jsx-runtime.ts": "export const jsx = 1;",
    };
    const names = expectSame(files, { ...OPTIONS, jsx: ts.JsxEmit.ReactJSX }).files.map(([name]) => name);
    expect(names.indexOf("react/jsx-runtime.ts")).toBeLessThan(names.indexOf("b.js"));
  });

  it("leaves JavaScript out without `allowJs`", () => {
    const { files } = expectSame({ "a.js": "1;", "b.ts": `import "./a";` }, { ...OPTIONS, allowJs: false });
    expect(files.some(([name]) => name === "a.js")).toBe(false);
  });
});

describe("syntax errors", () => {
  it.each([
    `let a: number = 1, b!: string; const f = (x?: number, public y = 1): void => {}; function g<T>(this: Window) {}`,
    `class A<T> extends B<T> implements C { private a?: number = 1; static accessor b = 1; readonly c; declare d; [key: string]: number; m?(): void {} constructor(); get x(): number { return 1; } abstract n(); async *o() {} static { } }`,
    `import type { a } from "a"; import { type b, c } from "b"; export type { d } from "d"; export { type e } from "e"; import f = require("f"); export = f;`,
    `interface I { a: () => void } type T = number; enum E { A } namespace N { let a: number; } module M {} declare const x; declare function y(); const enum Z { A } abstract class Q { }`,
    `f<number>(1); new F<number>(); tag<string>\`a\`; a!.b!(c as any, d satisfies D, e as const);`,
    `@a class A { @b m(@c x) {} @d p = 1; } @a export class B {} export @a class C {} @a export @b class D {} export default @a class {} @a function f() {} const o = { @a b: 1 }; @a let x; (@a class {});`,
    `export const a = ; let let = 1; if (`,
    `const a = <b c={1}>{d}</b>;`,
  ])("%s", (text) => {
    expect(expectSame({ "m.js": text, "a.js": "let x: number;" }).errors.length).toBeGreaterThan(0);
  });

  it("finds none in JavaScript, nor TypeScript's syntax in a TypeScript file", () => {
    const { errors } = expectSame({
      "a.js": `export default class A { static async *m({ a = 1 }, ...b) { await using x = y; } #p = a?.b; } export async function f() {}`,
      "b.ts": `enum E { A } abstract class B<T> implements C { private a?: T; } let x = y as any;`,
    });
    expect(errors).toEqual([]);
  });

  it("finds them behind 20,000 operands", () => {
    expect(expectSame({ "a.js": `x = ${"a + ".repeat(20_000)} (b as any);` }).errors).toHaveLength(1);
  });
});

it("hands lists to a walk's second callback", () => {
  const file = ts.createSourceFile("a.js", "f(1, 2); g();", ts.ScriptTarget.ES2022, true);
  const lists: number[] = [];
  forEachChild(
    file,
    () => undefined,
    (nodes) => void lists.push(nodes.length),
  );
  expect(lists).toEqual([2]);
});
