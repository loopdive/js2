// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Generate the _ast class hierarchy from CPython's abstract syntax description. */
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";

const tuple = (fields) => "(" + fields.map((f) => JSON.stringify(f.name) + ",").join("") + ")";

function fieldsOf(text) {
  if (!text) return [];
  return text.split(",").map((part) => {
    const field = /^(\w+)(\??\*?)\s+(\w+)$/.exec(part.trim());
    if (!field) throw new Error("Unrecognized ASDL field " + part);
    return { type: field[1], suffix: field[2], name: field[3] };
  });
}

function declaration(name, base, fields, attrs) {
  const lines = [
    "",
    "class " + name + "(" + base + "):",
    '    __module__ = "ast"',
    "    _fields = __match_args__ = " + tuple(fields),
  ];
  if (attrs.length) lines.push("    _attributes = " + tuple(attrs));
  for (const f of [...attrs, ...fields]) if (f.suffix === "?") lines.push("    " + f.name + " = None");
  const sequences = fields.filter((f) => f.suffix.endsWith("*"));
  if (sequences.length) lines.push("    _sequences = " + tuple(sequences));
  return lines.join("\n") + "\n";
}

function fieldTypes(name, fields) {
  const values = fields.map(({ name, type, suffix }) => {
    const value = { constant: "object", string: "str", identifier: "str" }[type] ?? type;
    const hint = suffix.endsWith("*") ? "list[" + value + "]" : suffix === "?" ? value + " | None" : value;
    return JSON.stringify(name) + ": " + hint;
  });
  return name + "._field_types = {" + values.join(", ") + "}\n";
}

export function astNodes() {
  const source = readFileSync(new URL("../third_party/cpython/Python.asdl", import.meta.url), "utf8");
  if (
    createHash("sha256").update(source).digest("hex") !==
    "d99947489df24a9a1121549e44138aa91408517755177dcb40ff54db1dae564a"
  )
    throw new Error("Review CPython's ASDL before updating the grammar");
  const grammar = source.replace(/--.*/g, "").split("{")[1].split("}")[0].trim();
  let result = "",
    types = "";
  const concrete = (name, base, fields, attrs) => {
    result += declaration(name, base, fields, attrs);
    types += fieldTypes(name, fields);
  };
  for (const rule of grammar.split(/\n\s*(?=\w+\s*=)/)) {
    const [head, body] = rule.split(/\s*=\s*/);
    const [choices, attrs] = body.trim().split(/\s+attributes\s+/);
    const attributes = attrs ? fieldsOf(attrs.slice(1, -1)) : [];
    if (choices.startsWith("(")) {
      concrete(head, "AST", fieldsOf(choices.slice(1, -1)), attributes);
      continue;
    }
    result += declaration(head, "AST", [], attributes);
    for (const choice of choices.split(/\s*\|\s*/)) {
      const match = /^(\w+)(?:\(([^)]*)\))?$/.exec(choice);
      if (!match) throw new Error("Unrecognized ASDL choice " + choice);
      concrete(match[1], head, fieldsOf(match[2]), []);
    }
  }
  // Resolve forward references only after the last class exists.
  return result + "\n" + types;
}
