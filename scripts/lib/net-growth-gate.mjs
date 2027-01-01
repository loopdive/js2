// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * A gate on patterns that a change may not add under `src/`. For each changed file it counts every pattern at the
 * change's own base and in the working tree, and fails when the sum over the files grew. Code that moves between files
 * adds nothing. A file listed under `<name>-allow:` in the frontmatter of a plan/issues/*.md file that the change edits
 * is left out of the sums.
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { baseBlob, changedPaths, changeSetAllowances, resolveChangeBase } from "./change-scope.mjs";
import { COMPILER_PATHS } from "./workspace-packages.mjs";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");

/**
 * @param {string} name the gate's name, and that of its allowance
 * @param {readonly string[]} folders the checked folders, with a trailing slash
 * @param {ReadonlyMap<string, RegExp>} patterns what is counted, by the name to report; global expressions
 * @param {string} advice what to do instead
 */
export function runNetGrowthGate({ name, folders, patterns, advice }) {
  const { base, how } = resolveChangeBase(REPO_ROOT);
  const changed = base && changedPaths(REPO_ROOT, base, ...COMPILER_PATHS);
  if (!changed) {
    console.error(`${name} gate: FAILED - no base to compare with (${how}). Fetch main.`);
    process.exit(1);
  }
  const allowed = changeSetAllowances(REPO_ROOT, base, `${name}-allow`);
  const paths = [...changed].filter(
    (path) => path.endsWith(".ts") && folders.some((folder) => path.startsWith(folder)) && !allowed.has(path),
  );
  const net = new Map([...patterns.keys()].map((pattern) => [pattern, 0]));
  const grown = [];
  for (const path of paths) {
    const file = join(REPO_ROOT, path);
    const before = baseBlob(REPO_ROOT, base, path) ?? "";
    const after = existsSync(file) ? readFileSync(file, "utf8") : "";
    for (const [pattern, expression] of patterns) {
      const was = before.match(expression)?.length ?? 0;
      const now = after.match(expression)?.length ?? 0;
      net.set(pattern, net.get(pattern) + now - was);
      if (now > was) grown.push({ path, pattern, was, now });
    }
  }
  const added = [...net].filter(([, growth]) => growth > 0);
  if (added.length > 0) {
    console.error(`${name} gate: FAILED - this change adds ${added.map(([key, by]) => `${key} +${by}`).join(", ")}.`);
    for (const { path, pattern, was, now } of grown) console.error(`  ${path}: ${pattern} ${was} -> ${now}`);
    console.error(
      `${advice}\nFor a deliberate addition list the file under \`${name}-allow:\` in this change's issue file.`,
    );
    process.exit(1);
  }
  console.log(`${name} gate: OK - nothing added in ${paths.length} changed file(s) (base: ${how}).`);
}
