import { parse } from "acorn";
let source = "";
let chunk = "";
export function append(unit) {
  chunk += String.fromCharCode(unit);
  if (chunk.length === 2048) {
    source += chunk;
    chunk = "";
  }
  return 0;
}
export function ready() {
  source += chunk;
  chunk = "";
  return source.length;
}
export function operation() {
  const ast = parse(source, { ecmaVersion: 2025, sourceType: "module" });
  let result = ast.type + ":" + ast.end;
  for (const node of ast.body) result += "|" + node.type + ":" + node.start + ":" + node.end;
  return result;
}
