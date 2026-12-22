// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8417, #8446) Rewrites the GC instructions of runtime bodies and program passes into neutral object operations, in
// place: the instructions a module writes, those it compares with, and the properties it reads of them. For branches that
// changed such a module before it was converted. It goes away with the rename of `src/runtime/wasmgc/`.
//
// Usage, from the root of the checkout:
//   node scripts/neutralize-runtime.mjs <file>...
//   node scripts/neutralize-runtime.mjs --merge   during a merge: for every conflict in `src` that one side has already
//                                                 converted, converts both sides and merges again; what they changed
//                                                 otherwise stays a conflict, and every other conflict is left alone
// It writes no file before all are converted, and names every GC instruction it left for a person to convert.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import prettier from "prettier";
import ts from "typescript";

const TYPE = { typeIdx: "type" };
const FIELD = { typeIdx: "type", fieldIdx: "field" };
/** GC instruction → [operation, renamed properties, property to add]. The inverse of `src/wasm/physical/neutral-to-gc.ts`. */
const OPERATIONS = {
  // Asked for any string of a file, "constructor" included.
  __proto__: null,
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
  "ref.test_null.eq": ["object.is", {}, "type: COMPARABLE_OBJECT, nullable: true"],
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
/** Compared by name, these need a look: the operation has a property that tells it from its sibling. */
const AMBIGUOUS = {
  __proto__: null,
  "ref.null.eq": "type",
  "ref.null": "type",
  "ref.cast": "nullable",
  "ref.cast_null": "nullable",
  "ref.test_null.eq": "nullable",
};
/** What a module imported for its GC instructions, and what it needs instead. */
const MOVED = {
  __proto__: null,
  Instr: "type NeutralInstr",
  EQ_HEAP_TYPE: "COMPARABLE_OBJECT",
  I31_HEAP_TYPE: "SMALL_INTEGER",
};
const GC_NAME = /"((?:struct|array|ref|i31|any|extern)\.[a-z_0-9.]+|(?:return_)?call_ref)"/g;
const NESTED = /^(block|loop|if|try|try_table)$/;
/** Records of a module that hold instructions. A pass reads those; runtime code only refers to a function by its record. */
const HOLDER = /^(PhysicalModuleStorage|WasmFunction|GlobalDef|Element)$/;
const MODEL = "wasm/model/neutral-instructions.js";
const MODEL_FILE = fileURLToPath(new URL(`../src/${MODEL}`, import.meta.url));
const CONFIG = fileURLToPath(new URL("../tsconfig.json", import.meta.url));

function neutralize(file, source, checker) {
  const text = (node) => node.getText(source);
  const edits = [];
  const replace = (node, value) => edits.push({ start: node.getStart(source), end: node.getEnd(), value });
  /** Names the file has to import from the model of neutral instructions. */
  const used = new Set();
  const isPass = file.includes("/wasmgc/program/");
  const byHand = new Set();

  const opOf = (literal) => {
    const property = literal.properties.find((p) => ts.isPropertyAssignment(p) && text(p.name) === "op");
    const value =
      property && ts.isAsExpression(property.initializer) ? property.initializer.expression : property?.initializer;
    return value && ts.isStringLiteral(value) ? value : undefined;
  };

  /** The renamed properties of what `expression` can be: `undefined` for no GC instruction, `null` for a mixture. */
  const renamedOf = (expression) => {
    const type = checker.getNonNullableType(checker.getTypeAtLocation(expression));
    const rules = (type.isUnion() ? type.types : [type]).map((member) => {
      const op = member.getProperty("op");
      const value = op && checker.getTypeOfSymbol(op);
      return value?.isStringLiteral() ? OPERATIONS[value.value]?.[1] : undefined;
    });
    if (!rules.some(Boolean)) return;
    return rules.every((rule) => rule && JSON.stringify(rule) === JSON.stringify(rules[0])) ? rules[0] : null;
  };
  const renameRead = (name, expression) => {
    if (!/^(typeIdx|fieldIdx|funcIdx|dstTypeIdx|srcTypeIdx)$/.test(text(name))) return;
    const renamed = renamedOf(expression);
    if (renamed === null) byHand.add(`${text(name)} of several instructions`);
    else if (renamed?.[text(name)]) replace(name, renamed[text(name)]);
  };

  const instruction = (literal) => {
    const op = opOf(literal);
    const rule = op && OPERATIONS[op.text];
    if (!op)
      for (const spread of literal.properties.filter(ts.isSpreadAssignment))
        for (const property of literal.properties)
          if (ts.isPropertyAssignment(property)) renameRead(property.name, spread.expression);
    if (!rule) return;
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

  /** `{ op: "ref.cast" }` or `{ op: "ref.cast" as const }`, which `instruction` converts. */
  const isWritten = ({ parent }) => ts.isPropertyAssignment(ts.isAsExpression(parent) ? parent.parent : parent);
  /** `(index: number): Instr => ({ op: "local.get", index })` serves GC code as well. */
  const isPlainHelper = (reference) => {
    const fn = reference.parent;
    if (!ts.isArrowFunction(fn) || fn.type !== reference) return false;
    const body = ts.isParenthesizedExpression(fn.body) ? fn.body.expression : fn.body;
    const op = ts.isObjectLiteralExpression(body) ? opOf(body) : undefined;
    return op !== undefined && !OPERATIONS[op.text] && !NESTED.test(op.text);
  };

  let model;
  const convertImport = (declaration) => {
    const names = declaration.importClause?.namedBindings?.elements;
    if (!names) return;
    const from = declaration.moduleSpecifier.text;
    if (from.endsWith(MODEL)) model = { declaration, from, names: names.map(text) };
    const imported = names.map((name) => text(name).replace("type ", ""));
    if (names.some((name) => name.propertyName?.text === "Instr")) byHand.add("an alias of Instr");
    if (!imported.some((name) => MOVED[name])) return;
    const rest = names.filter((_, index) => !MOVED[imported[index]]).map(text);
    const word = declaration.importClause.isTypeOnly ? "import type" : "import";
    if (rest.length) replace(declaration, `${word} { ${rest.join(", ")} } from "${from}";`);
    else edits.push({ start: declaration.getStart(source), end: declaration.getEnd() + 1, value: "" });
    if (!imported.includes("Instr")) return;
    model ??= {
      after: declaration,
      from: from.replace(/(wasm\/model\/instructions|ir\/types)\.js$/, MODEL),
      names: [],
    };
  };

  const visit = (node) => {
    if (ts.isImportDeclaration(node)) return convertImport(node);
    if (ts.isObjectLiteralExpression(node)) instruction(node);
    if (ts.isPropertyAccessExpression(node)) renameRead(node.name, node.expression);
    // What a pass takes from a runtime body is in its own notation now.
    if (ts.isCallExpression(node) && text(node.expression) === "neutralToGc") {
      edits.push({ start: node.getStart(source), end: node.arguments[0].getStart(source), value: "" });
      edits.push({ start: node.arguments.end, end: node.getEnd(), value: "" });
    }
    if (ts.isStringLiteral(node) && OPERATIONS[node.text] && !isWritten(node)) {
      if (AMBIGUOUS[node.text]) byHand.add(`${AMBIGUOUS[node.text]} at ${node.text}`);
      replace(node, `"${OPERATIONS[node.text][0]}"`);
    }
    if (ts.isTypeReferenceNode(node) && !node.typeArguments && isPass && HOLDER.test(text(node.typeName))) {
      used.add("type NeutralInstr");
      replace(node, `${text(node.typeName)}<NeutralInstr>`);
    }
    if (ts.isTypeReferenceNode(node) && text(node.typeName) === "Instr") {
      const type = isPlainHelper(node) ? "PlainInstr" : "NeutralInstr";
      used.add(`type ${type}`);
      replace(node, type);
      return;
    }
    if (ts.isIdentifier(node) && MOVED[node.text] && node.text !== "Instr") {
      used.add(MOVED[node.text]);
      replace(node, MOVED[node.text]);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);

  if (used.size) {
    // A file without `Instr` gets the import below its last one.
    model ??= {
      after: source.statements.filter(ts.isImportDeclaration).at(-1),
      from: relative(resolve(file, ".."), MODEL_FILE),
      names: [],
    };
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
  for (const [, name] of out.matchAll(GC_NAME)) byHand.add(name);
  return { file, out, note: `${edits.length} edits${byHand.size ? `, by hand: ${[...byHand].join(" ")}` : ""}` };
}

const { config } = ts.readConfigFile(CONFIG, ts.sys.readFile);
const { options } = ts.parseJsonConfigFileContent(config, ts.sys, resolve(CONFIG, ".."));
/** The files as they lie in the checkout, converted and formatted. */
async function convert(files) {
  const program = ts.createProgram(files, options);
  const converted = files.map((file) => neutralize(file, program.getSourceFile(file), program.getTypeChecker()));
  const format = async ({ file, out, note }) => {
    console.log(`${relative(".", file)}: ${note}`);
    return prettier.format(out, { ...(await prettier.resolveConfig(file)), filepath: file });
  };
  return Promise.all(converted.map(format));
}
const write = (files, contents) => files.forEach((file, index) => writeFileSync(file, contents[index]));

const LIMITS = { encoding: "utf8", maxBuffer: 1 << 28 };
/** The merge of three texts, and how many conflicts it has. */
function mergeTexts(texts) {
  const folder = mkdtempSync(join(tmpdir(), "neutralize-"));
  const names = ["ours", "base", "theirs"].map((side) => join(folder, side));
  write(names, texts);
  const { stdout, status } = spawnSync(
    "git",
    ["merge-file", "-p", "-L", "ours", "-L", "base", "-L", "theirs", ...names],
    LIMITS,
  );
  rmSync(folder, { recursive: true });
  return { stdout, status };
}

async function mergeAgain() {
  const git = (...args) => execFileSync("git", args, LIMITS);
  const paths = git("ls-files", "--unmerged", "--", "src").split("\n").filter(Boolean);
  const stages = Map.groupBy(paths, (line) => line.split("\t")[1]);
  const files = [...stages.keys()].filter((file) => stages.get(file).length === 3);
  const conflicts = files.map((file) => readFileSync(file, "utf8"));
  const sides = [];
  try {
    for (const [stage, side] of [
      [2, "ours"],
      [1, "base"],
      [3, "theirs"],
    ]) {
      console.log(`\n${side}`);
      const before = files.map((file) => git("show", `:${stage}:${file}`));
      write(files, before);
      sides.push({ before, after: await convert(files.map((file) => resolve(file))) });
    }
  } finally {
    write(files, conflicts);
  }
  // A file that keeps GC instructions on purpose is not one the conversion leaves as it is.
  const isConverted = ({ before, after }, index) =>
    before[index] === after[index] && before[index].includes("NeutralInstr");
  console.log("\nconflicts left for a person");
  for (const [file, { length }] of stages) if (length < 3) console.log(`${file}: not on every side, left alone`);
  files.forEach((file, index) => {
    if (!isConverted(sides[0], index) && !isConverted(sides[2], index))
      return console.log(`${file}: converted on neither side, left alone`);
    const { stdout, status } = mergeTexts(sides.map(({ after }) => after[index]));
    writeFileSync(file, stdout);
    if (status) console.log(`${file}: ${status}`);
  });
}

if (process.argv[2] === "--merge") await mergeAgain();
else {
  const files = process.argv.slice(2).map((file) => resolve(file));
  write(files, await convert(files));
}
