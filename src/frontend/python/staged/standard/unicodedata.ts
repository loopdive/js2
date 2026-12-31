// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The public functions of unicodedata on strings known during evaluation. */
import { refuse } from "../../diagnostics.js";
import type { Node } from "../../syntax.js";
import {
  characterByName,
  normalized,
  unicodeVersion,
  unicodeText,
  unicodeNumber,
  type TextProperty,
  type NumberProperty,
} from "../../unicode.js";
import { raise } from "../errors.js";
import { bool, Cells, float, int, ModuleObject, str, type Value, type Builtin } from "../values.js";

function text(value: Value, at: Node): string {
  if (value.kind === "instance" && value.strValue) value = value.strValue;
  if (value.kind === "dynamic") return refuse("unicodedata needs a known string", at);
  if (value.kind !== "str") return raise("TypeError", "expected a string", at);
  return value.value;
}
function character(value: Value, at: Node): number {
  const char = text(value, at);
  const code = char.codePointAt(0);
  if (code === undefined || char.length !== (code > 65535 ? 2 : 1))
    return raise("TypeError", "expected a character", at);
  return code;
}
const missing = {
  name: "no such name",
  digit: "not a digit",
  decimal: "not a decimal",
  numeric: "not a numeric character",
};

export function unicodeModule(old = false): ModuleObject {
  const cells = new Cells();
  cells.set("unidata_version", str(old ? "3.2.0" : unicodeVersion()));
  if (!old) cells.set("ucd_3_2_0", unicodeModule(true));
  function add(name: string, least: number, most: number, body: (value: Value, at: Node, second?: Value) => Value) {
    const call: Builtin["call"] = ({ values, keywords }, at) => {
      if (keywords.size || values.length < least || values.length > most)
        return raise("TypeError", "invalid arguments to " + name + "()", at);
      return body(values[0]!, at, values[1]);
    };
    cells.set(name, { kind: "builtin", name, call });
  }
  function stringProperty(key: TextProperty) {
    add(key, 1, key === "name" ? 2 : 1, (value, at, fallback) => {
      const result = unicodeText(key, character(value, at), old);
      if (result !== undefined) return str(result);
      if (key !== "name") throw Error("Missing CPython Unicode property " + key);
      return fallback ?? raise("ValueError", missing.name, at);
    });
  }
  function numberProperty(key: NumberProperty) {
    add(key, 1, key in missing ? 2 : 1, (value, at, fallback) => {
      const result = unicodeNumber(key, character(value, at), old);
      if (result !== undefined) return key === "numeric" ? float(result) : int(result);
      if (key === "combining" || key === "mirrored") throw Error("Missing CPython Unicode property " + key);
      return fallback ?? raise("ValueError", missing[key], at);
    });
  }
  for (const key of ["name", "category", "bidirectional", "decomposition", "east_asian_width"] as const)
    stringProperty(key);
  for (const key of ["digit", "decimal", "numeric", "combining", "mirrored"] as const) numberProperty(key);
  add("lookup", 1, 1, (value, at) => {
    const name = text(value, at);
    const result = characterByName(name, old, true);
    if (result === undefined)
      return raise("KeyError", name.length > 256 ? "name too long" : "undefined character name '" + name + "'", at);
    return str(result);
  });
  for (const key of ["normalize", "is_normalized"]) {
    add(key, 2, 2, (value, at, second) => {
      const form = text(value, at),
        source = text(second!, at);
      if (source && !["NFC", "NFKC", "NFD", "NFKD"].includes(form))
        return raise("ValueError", "invalid normalization form", at);
      const result = normalized(source, form, old);
      return key === "is_normalized" ? bool(source === result) : str(result);
    });
  }
  return new ModuleObject(old ? "ucd_3_2_0" : "unicodedata", cells, "library");
}
