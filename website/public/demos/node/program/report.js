// Reads all files of a folder and prints their sizes and the TODO comments in them: node report.js <folder>
import { readdirSync, readFileSync } from "node:fs";
import { extname, join, relative } from "node:path";

/** The paths of all files below `folder`. */
function* filesIn(folder) {
  const entries = readdirSync(folder, { withFileTypes: true });
  for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const path = join(folder, entry.name);
    if (entry.isDirectory()) yield* filesIn(path);
    else yield path;
  }
}

const [folder = "."] = process.argv.slice(2);
const kinds = new Map();
const todos = [];

try {
  for (const path of filesIn(folder)) {
    const lines = readFileSync(path, "utf8").trimEnd().split("\n");
    const kind = extname(path) || "(none)";
    const { files, count } = kinds.get(kind) ?? { files: 0, count: 0 };
    kinds.set(kind, { files: files + 1, count: count + lines.length });
    lines.forEach((line, index) => {
      const [, text] = /\bTODO:?\s*(.+)/.exec(line) ?? [];
      if (text) todos.push(`${relative(folder, path)}:${index + 1}  ${text}`);
    });
  }
} catch (error) {
  console.error(`report: ${error.message}`);
  process.exit(1);
}

console.log("Kind      Files   Lines");
for (const [kind, { files, count }] of [...kinds].sort(([, a], [, b]) => b.count - a.count)) {
  console.log(`${kind.padEnd(8)}${String(files).padStart(7)}${count.toLocaleString("en-US").padStart(8)}`);
}
console.log(`\n${todos.length} open ${todos.length === 1 ? "task" : "tasks"}`);
for (const todo of todos) console.log(`  ${todo}`);
