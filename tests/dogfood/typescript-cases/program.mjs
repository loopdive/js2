// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10211) The program that runs TypeScript's own compiler test cases: the published `lib/typescript.js` up to the
 * checker, the release's `typeWriter.ts`, which writes the types and symbols of a case, and the harness in `program/`.
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";

import { compilerText, STAGES } from "../../../scripts/typescript-compiler/program.mts";

export const CASE_EXPORTS = [
  { name: "put", arity: 1 },
  { name: "file", arity: 0 },
  { name: "test", arity: 0 },
  { name: "at", arity: 1 },
];

/** Functions of TypeScript's language service that `typeWriter.ts` needs, which lie behind the checker. */
const SERVICE_FUNCTIONS = [
  "getMeaningFromDeclaration",
  "isLabelName",
  "isLabelOfLabeledStatement",
  "isJumpStatementTarget",
  "getMeaningFromRightHandSideOfImportEquals",
  "isInRightSideOfInternalImportEqualsDeclaration",
  "isNamespaceReference",
  "isTypeReference",
  "isQualifiedNameNamespaceReference",
  "isPropertyAccessNamespaceReference",
];

/** The text from `start` to the end of the first `end` behind it. */
function part(text, start, end) {
  const from = text.indexOf(start);
  const to = text.indexOf(end, from);
  if (from < 0 || to < 0) throw new Error(`the release has no ${start.trim()}`);
  return text.slice(from, to + end.length);
}

/** `typeWriter.ts` as a script: its imports are names of the program, and methods of the public node objects are calls. */
function typeWriter(ts, root) {
  const source = readFileSync(join(root, "src/harness/typeWriter.ts"), "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext },
  });
  return outputText
    .replace(/^import .*?;$/gms, "")
    .replace(/^export /gm, "")
    .replace(/\bts\.(?=[A-Za-z])/g, "")
    .replace(/([\w.]+)\.getLineAndCharacterOfPosition\(/g, "getLineAndCharacterOfPosition($1, ")
    .replaceAll("declaration.getSourceFile()", "getSourceFileOfNode(declaration)")
    .replaceAll("node.getText()", "getTextOfNode(node)");
}

/** The program's text, for the published package at `entry` and the checkout of its release at `root`. */
export function casesProgram(entry, root) {
  const library = readFileSync(entry, "utf8");
  const compiler = compilerText(`compiler/${STAGES.checker}`, library);
  const services = SERVICE_FUNCTIONS.filter((name) => !compiler.includes(`\nfunction ${name}(`)).map((name) =>
    part(library, `\nfunction ${name}(`, "\n}\n"),
  );
  const harness = ["compile", "baselines", "entry"].map((name) =>
    readFileSync(new URL(`program/${name}.js`, import.meta.url), "utf8"),
  );
  const meaning = part(library, "var SemanticMeaning = ", "})(SemanticMeaning || {});");
  return [compiler, meaning, ...services, typeWriter(createRequire(entry)(entry), root), ...harness].join("\n");
}
