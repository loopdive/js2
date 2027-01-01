// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// Clang knows which i32 arguments are callbacks. Wasm function types alone cannot tell.
import { appendFileSync, readFileSync } from "node:fs";

const [, , file, ast] = process.argv;
const module = new WebAssembly.Module(readFileSync(file));
const exported = new Set(
  WebAssembly.Module.exports(module)
    .filter((e) => e.kind === "function")
    .map((e) => e.name),
);
const slots = [];

// Multi-field C structs are passed by address, even for callbacks.
const declarations = JSON.parse(readFileSync(ast, "utf8")).inner;
const records = new Set(
  declarations
    .filter(
      (d) =>
        d.kind === "RecordDecl" && d.tagUsed === "struct" && d.inner?.filter((m) => m.kind === "FieldDecl").length > 1,
    )
    .map((d) => d.id),
);
const indirect = new Set(
  declarations
    .filter((d) => d.kind === "TypedefDecl" && records.has(d.inner?.[0]?.ownedTagDecl?.id))
    .map((d) => d.name),
);

// Mirror the scalar encoding in foreign-calls.c. Reject unrecognized declarations.
function scalar(name) {
  if (indirect.has(name)) return 6;
  if (name.endsWith("*") || /^(?:(?:unsigned|signed) )?(?:char|short|int|long)$/.test(name)) return 1;
  if (/^(?:unsigned )?long long$/.test(name)) return 2;
  return { float: 3, double: 4, void: 5 }[name] ?? 0;
}
function signature(text) {
  const match = /^(.+?)\s*\(\*\)\((.+)\)$/.exec(text);
  if (!match) return -1;
  const types = [match[1], ...match[2].split(", ")].map(scalar);
  return types.length <= 10 && types.every(Number.isInteger) && !types.includes(0)
    ? types.reduceRight((n, t) => n * 8 + t, 0)
    : -1;
}
for (const fn of declarations) {
  if (fn.kind !== "FunctionDecl" || !exported.has(fn.name) || !fn.inner?.some((n) => n.kind === "CompoundStmt"))
    continue;
  const args = fn.inner.filter((n) => n.kind === "ParmVarDecl");
  for (const [index, { type }] of args.entries()) {
    const text = type.desugaredQualType ?? type.qualType;
    if (text.includes("(*)")) slots.push([fn.name, index, signature(text)]);
  }
}
function length(n) {
  return n < 128 ? [n] : [(n & 127) | 128, ...length(n >>> 7)];
}
if (slots.length) {
  const name = Buffer.from("js2.callbacks");
  const payload = Buffer.concat([Buffer.from(length(name.length)), name, Buffer.from(JSON.stringify(slots))]);
  appendFileSync(file, Buffer.concat([Buffer.from([0, ...length(payload.length)]), payload]));
}
