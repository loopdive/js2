/*
Adapted from js-runtimes/js-runtimes.github.io, fork/bench/programs/typescript.js
Commit 3e3bab3d575dad4dfdfb649b2f6feac3ee8ead06 (formatted, with an optional verification result).

MIT License

Copyright (c) 2025 test262.fyi

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

*/
// Checks the types of a small program and turns it into JavaScript, with the TypeScript compiler.
import ts from "typescript";

const library = `
interface Array<T> { length: number; [n: number]: T; push(...items: T[]): number; map<U>(f: (value: T, index: number) => U): U[]; filter(f: (value: T) => boolean): T[] }
interface Boolean {} interface CallableFunction {} interface Function {} interface IArguments {} interface NewableFunction {} interface Object {} interface RegExp {}
interface Number { toFixed(digits?: number): string } interface String { length: number; toUpperCase(): string }
type Partial<T> = { [P in keyof T]?: T[P] }; type Pick<T, K extends keyof T> = { [P in K]: T[P] };`;
const unit = (i) => `
export interface Shape${i} { readonly kind: 'circle' | 'square'; size: number; label?: string }
export type Update${i} = Partial<Pick<Shape${i}, 'size' | 'label'>>;
export class Store${i}<T extends Shape${i}> {
  private items: T[] = [];
  constructor(public name: string) {}
  add(item: T): this { this.items.push(item); return this; }
  sizes(): number[] { return this.items.filter(x => x.kind === 'circle').map(x => x.size * ${i}); }
}
export const update${i} = <T extends Shape${i}>(shape: T, change: Update${i}): T => ({ ...shape, ...change });
const wrong${i}: number = new Store${i}<Shape${i}>('s').sizes().map(n => n.toFixed(2));
export enum Level${i} { Low = ${i}, High }`;
const texts = { "lib.d.ts": library, "main.ts": Array.from({ length: 40 }, (_, i) => unit(i)).join("\n") };

export const rounds = 8;
export default (verify) => {
  const options = {
    target: ts.ScriptTarget.ES2020,
    module: ts.ModuleKind.ESNext,
    strict: true,
    lib: ["lib.d.ts"],
    types: [],
  };
  let output = "";
  const host = {
    getSourceFile: (name, target) =>
      texts[name] === undefined ? undefined : ts.createSourceFile(name, texts[name], target, true),
    getDefaultLibFileName: () => "lib.d.ts",
    getDefaultLibLocation: () => "",
    getCurrentDirectory: () => "",
    getCanonicalFileName: (name) => name,
    getNewLine: () => "\n",
    useCaseSensitiveFileNames: () => true,
    fileExists: (name) => name in texts,
    readFile: (name) => texts[name],
    writeFile: (_, text) => {
      output += text;
    },
  };
  const program = ts.createProgram(["main.ts"], options, host);
  const problems = ts
    .getPreEmitDiagnostics(program)
    .map(({ code, start, messageText }) => `${code} ${start} ${ts.flattenDiagnosticMessageText(messageText, " ")}`);
  program.emit();
  const answer = `${problems.length} ${problems[0]} ${problems.at(-1)}\n${output}`;
  return verify ? answer + "\n" + problems.join("\n") : answer;
};
