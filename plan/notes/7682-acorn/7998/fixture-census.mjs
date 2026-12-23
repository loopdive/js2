// #7998 check (copied by the polish pass): a source-regex census of tests/fixtures/prepared-proving-programs.json.
//   cd <tree> && node <this file> tests/fixtures/prepared-proving-programs.json
import { readFileSync } from "node:fs";
const path = process.argv[2];
const rows = JSON.parse(readFileSync(path, "utf8"));
const byTarget = new Map();
let deferred = 0;
const bindingRows = [];
const exportFnRows = [];
const optionKeys = new Map();
for (const [i, row] of rows.entries()) {
  const t = row.options?.target ?? "(default)";
  byTarget.set(t, (byTarget.get(t) ?? 0) + 1);
  if (row.options?.deferTopLevelInit) deferred++;
  for (const k of Object.keys(row.options ?? {})) optionKeys.set(k, (optionKeys.get(k) ?? 0) + 1);
  const src = Object.values(row.files).join("\n");
  if (
    /(^|[\s;{}])export\s+(let|var|const)\s/m.test(src) ||
    /export\s*\{[^}]*\}/.test(src) ||
    /export\s+default\s/.test(src)
  )
    bindingRows.push([i, t, src.slice(0, 160).replace(/\s+/g, " ")]);
  if (/export\s+(async\s+)?function/.test(src)) exportFnRows.push(i);
}
console.log("rows", rows.length);
console.log("targets", JSON.stringify([...byTarget]));
console.log("deferred", deferred);
console.log("option keys", JSON.stringify([...optionKeys]));
console.log("rows with export let/var/const, export {..} or export default:", bindingRows.length);
for (const r of bindingRows) console.log("  ", r[0], r[1], "|", r[2]);
console.log("rows with export function:", exportFnRows.length);
