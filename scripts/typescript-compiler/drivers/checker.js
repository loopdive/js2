// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// Runs behind TypeScript's own compiled compiler (see ../program.mts), which puts its library files in LIBS.
// `run(i)` type-checks and emits a program and gives the text that is compared.
const INPUTS = [
  `interface Shape { area(): number }
class Circle implements Shape { constructor(private r: number) {} area() { return Math.PI * this.r ** 2; } }
class Square implements Shape { constructor(private s: number) {} aera() { return this.s * this.s; } }
const shapes: Shape[] = [new Circle(1), new Square(2)];
const total = shapes.map((s) => s.area()).reduce((a, b) => a + b, 0);
const text: string = total;
export { total };`,
  `type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
function visit<T>(value: Json, f: (leaf: string | number) => T): T[] {
  if (Array.isArray(value)) return value.flatMap((v) => visit(v, f));
  if (typeof value === "object" && value !== null) return Object.keys(value).map((k) => visit(value[k], f)).reduce((a, b) => a.concat(b), []);
  return typeof value === "string" || typeof value === "number" ? [f(value)] : [];
}
type Keys<T> = { [K in keyof T]: T[K] extends Function ? K : never }[keyof T];
const k: Keys<{ a: string; b(): void }> = "a";
export const all = visit({ a: [1, "x"], b: { c: true } }, (leaf) => leaf.toFixed(2));`,
  `export async function load(urls: Set<string>, get: (u: string) => Promise<{ ok: boolean; body?: string }>) {
  const out = new Map<string, string>();
  for (const url of urls) { const { ok, body = "" } = await get(url); if (ok) out.set(url, body.toUpperCase()); }
  return [...out.entries()].map(([key, value]) => \`\${key}:\${value.size}\`);
}
export function* count(n: number) { while (n-- > 0) yield n; }
const first: string = count(3).next().value;`,
];
function run(i) {
  const files = new Map([["/a.ts", INPUTS[i]]]);
  for (const [name, text] of LIBS) files.set("/" + name, text);
  let out = "";
  const host = {
    getSourceFile: (name, v) => (files.has(name) ? createSourceFile(name, files.get(name), v, true) : undefined),
    getDefaultLibFileName: () => "/lib.es2015.d.ts",
    getDefaultLibLocation: () => "/",
    writeFile: (name, text) => {
      out += "== " + name + "\n" + text;
    },
    getCurrentDirectory: () => "/",
    getCanonicalFileName: (f) => f,
    useCaseSensitiveFileNames: () => true,
    getNewLine: () => "\n",
    fileExists: (f) => files.has(f),
    readFile: (f) => files.get(f),
  };
  const program = createProgram(
    ["/a.ts"],
    {
      target: i === 2 ? 1 : 2,
      module: 99,
      strict: true,
      newLine: 1,
      downlevelIteration: true,
      lib: ["lib.es2015.d.ts"],
      declaration: true,
      types: [],
    },
    host,
  );
  for (const d of getPreEmitDiagnostics(program))
    out +=
      (d.file ? d.file.fileName : "") +
      ":" +
      d.start +
      " TS" +
      d.code +
      " " +
      flattenDiagnosticMessageText(d.messageText, "\n") +
      "\n";
  program.emit();
  return out;
}
