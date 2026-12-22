// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8417) Rewrites the GC instructions of runtime body modules into neutral object operations, in place. For branches
// that changed the runtime before it was converted: on a conflict, take the branch's side and run this on the file.
// It goes away with the rename of `src/runtime/wasmgc/`.
//
// Usage: node scripts/neutralize-runtime.mjs <file>...   (then run prettier on the files)
import { readFileSync, writeFileSync } from "node:fs";
import ts from "typescript";

const TYPE = { typeIdx: "type" };
const FIELD = { typeIdx: "type", fieldIdx: "field" };
/** GC instruction → [operation, renamed properties, property to add]. The inverse of `src/wasm/physical/neutral-to-gc.ts`. */
const OPERATIONS = {
  "struct.new": ["record.new", TYPE],
  "struct.get": ["record.get", FIELD],
  "struct.set": ["record.set", FIELD],
  "array.new": ["sequence.new", TYPE],
  "array.new_default": ["sequence.new_default", TYPE],
  "array.new_fixed": ["sequence.new_fixed", TYPE],
  "array.get": ["sequence.get", TYPE],
  "array.get_u": ["sequence.get_unsigned", TYPE],
  "array.set": ["sequence.set", TYPE],
  "array.len": ["sequence.length", {}],
  "array.copy": ["sequence.copy", { dstTypeIdx: "to", srcTypeIdx: "from" }],
  "array.fill": ["sequence.fill", TYPE],
  "ref.null": ["object.null", TYPE],
  "ref.null.eq": ["object.null", {}, "type: COMPARABLE_OBJECT"],
  "ref.is_null": ["object.is_null", {}],
  "ref.as_non_null": ["object.non_null", {}],
  "ref.eq": ["object.same", {}],
  "ref.test": ["object.is", TYPE],
  "ref.cast": ["object.as", TYPE],
  "ref.cast_null": ["object.as", TYPE, "nullable: true"],
  "ref.null.extern": ["value.null", {}],
  "any.convert_extern": ["value.to_object", {}],
  "extern.convert_any": ["value.from_object", {}],
  "ref.i31": ["integer.box", {}],
  "i31.get_s": ["integer.unbox", {}],
  "ref.null.func": ["function.null", {}],
  "ref.func": ["function.value", { funcIdx: "function" }],
  call_ref: ["function.call", TYPE],
};
const GC_NAME = /^(struct|array|ref|i31|any|extern|call_ref|return_call_ref)\b/;
const NESTED = /^(block|loop|if|try|try_table)$/;
const MODEL = "wasm/model/neutral-instructions.js";

function neutralize(file) {
  const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
  const text = (node) => node.getText(source);
  const edits = [];
  const replace = (node, value) => edits.push({ start: node.getStart(source), end: node.getEnd(), value });
  /** Names the file has to import from the model of neutral instructions. */
  const used = new Set();
  const unconverted = new Set();

  const opOf = (literal) => {
    const property = literal.properties.find((p) => ts.isPropertyAssignment(p) && text(p.name) === "op");
    const value =
      property && ts.isAsExpression(property.initializer) ? property.initializer.expression : property?.initializer;
    return value && ts.isStringLiteral(value) ? value : undefined;
  };

  const instruction = (literal) => {
    const op = opOf(literal);
    const rule = op && OPERATIONS[op.text];
    if (!rule) {
      if (op && GC_NAME.test(op.text)) unconverted.add(op.text);
      return;
    }
    const [operation, renamed, added] = rule;
    replace(op, `"${operation}"`);
    for (const property of literal.properties) {
      const name = property.name && text(property.name);
      if (!renamed[name]) continue;
      if (ts.isShorthandPropertyAssignment(property)) replace(property, `${renamed[name]}: ${name}`);
      else replace(property.name, renamed[name]);
    }
    if (!added) return;
    const end = literal.properties.at(-1).getEnd();
    edits.push({ start: end, end, value: `, ${added}` });
    if (added.includes("COMPARABLE_OBJECT")) used.add("COMPARABLE_OBJECT");
  };

  /** `(index: number): Instr => ({ op: "local.get", index })` serves GC code as well. */
  const isPlainHelper = (reference) => {
    const fn = reference.parent;
    if (!ts.isArrowFunction(fn) || fn.type !== reference) return false;
    const body = ts.isParenthesizedExpression(fn.body) ? fn.body.expression : fn.body;
    const op = ts.isObjectLiteralExpression(body) ? opOf(body) : undefined;
    return op !== undefined && !OPERATIONS[op.text] && !NESTED.test(op.text);
  };

  let model;
  const importInstr = (declaration) => {
    const names = declaration.importClause?.namedBindings?.elements;
    if (!names) return;
    const from = declaration.moduleSpecifier.text;
    if (from.endsWith(MODEL)) model = { declaration, from, names: names.map(text) };
    const at = names.findIndex((name) => text(name).replace("type ", "") === "Instr");
    if (at < 0) return;
    const rest = names.filter((_, index) => index !== at).map(text);
    const word = declaration.importClause.isTypeOnly ? "import type" : "import";
    replace(declaration, rest.length ? `${word} { ${rest.join(", ")} } from "${from}";` : "");
    model ??= {
      after: declaration,
      from: from.replace(/(wasm\/model\/instructions|ir\/types)\.js$/, MODEL),
      names: [],
    };
  };

  const visit = (node) => {
    if (ts.isImportDeclaration(node)) return importInstr(node);
    if (ts.isObjectLiteralExpression(node)) instruction(node);
    if (ts.isTypeReferenceNode(node) && text(node.typeName) === "Instr") {
      const type = isPlainHelper(node) ? "PlainInstr" : "NeutralInstr";
      used.add(`type ${type}`);
      replace(node, type);
      return;
    }
    ts.forEachChild(node, visit);
  };
  visit(source);

  if (used.size) {
    if (!model) throw new Error(`${file}: no import of Instr to replace`);
    const typeOnly = model.declaration?.importClause.isTypeOnly;
    const names = new Set([...model.names.map((name) => (typeOnly ? `type ${name}` : name)), ...used]);
    const allTypes = [...names].every((name) => name.startsWith("type "));
    const list = [...names].sort().map((name) => (allTypes ? name.slice("type ".length) : name));
    const line = `import ${allTypes ? "type " : ""}{ ${list.join(", ")} } from "${model.from}";`;
    if (model.declaration) replace(model.declaration, line);
    else edits.push({ start: model.after.getEnd(), end: model.after.getEnd(), value: `\n${line}` });
  }
  let out = source.text;
  for (const { start, end, value } of edits.sort((a, b) => b.start - a.start || b.end - a.end))
    out = out.slice(0, start) + value + out.slice(end);
  writeFileSync(file, out);
  const left = unconverted.size ? `, by hand: ${[...unconverted].join(" ")}` : "";
  console.log(`${file}: ${edits.length} edits${left}`);
}

for (const file of process.argv.slice(2)) neutralize(file);
