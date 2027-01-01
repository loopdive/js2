// Lever 1, a static count: which files under the given folders walk the syntax tree or the IR themselves
// (forEachChild, a visitor over statements/instructions), and which ask the object flow.
import fs from "node:fs";
import path from "node:path";
import { codeLines } from "../../scripts/lib/line-counts.mjs";
const roots = process.argv.slice(2);
const files = [];
for (const root of roots)
  (function walk(dir) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith(".ts")) files.push(p);
    }
  })(root);
const K = {
  ast: /forEachChild\s*\(|ts\.forEachChild|visitEachChild|walkNode\(|forEachDescendant|descendantsOf\(/,
  ir: /for \(const (?:instr|instruction|op|block) of [\w.]*(?:instrs|instructions|body|blocks)\b|walkInstructions|forEachInstr|walkChildren\(|rewriteChildren\(|walkInstructionDag\(/,
  flow: /object-flow\//,
};
const out = {};
for (const f of files) {
  const text = fs.readFileSync(f, "utf8");
  const n = codeLines(f, text);
  const top = f
    .split("/")
    .slice(0, f.startsWith("src/ir/analysis/object-flow") ? 4 : 3)
    .join("/");
  const row = (out[top] ??= { files: 0, lines: 0, ast: 0, astLines: 0, ir: 0, irLines: 0, flow: 0, flowLines: 0 });
  row.files++;
  row.lines += n;
  for (const k of Object.keys(K))
    if (K[k].test(text)) {
      row[k]++;
      row[k + "Lines"] += n;
    }
}
for (const [k, r] of Object.entries(out))
  console.log(
    k.padEnd(30),
    `files ${r.files} lines ${r.lines} | walk the syntax tree: ${r.ast} files ${r.astLines} lines | walk IR or Wasm instructions: ${r.ir} files ${r.irLines} lines | import the object flow: ${r.flow} files ${r.flowLines} lines`,
  );
