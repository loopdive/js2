// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Python's binary text operations classify ASCII bytes only, independent of the locale. */
import type { Node } from "../syntax.js";
import { byteWidth, byteMethod, binaryResult } from "./byte-methods.js";
import { raise } from "./errors.js";
import { MAX_SSIZE } from "./indices.js";
import { repeated } from "./scalars.js";
import { bool, typeName, type Value } from "./values.js";

function predicate(name: string, test: (text: string) => boolean) {
  return byteMethod(name, 0, 0, (_, self) => bool(test(self.value)));
}

function change(name: string, map: (text: string) => string) {
  return byteMethod(name, 0, 0, (_, self) => binaryResult(self, map(self.value)));
}

const upper = (c: string) => c.toUpperCase();
const lower = (c: string) => c.toLowerCase();
const capitalize = (s: string) => s.slice(0, 1).replace(/[a-z]/, upper) + s.slice(1).replace(/[A-Z]/g, lower);

function fillByte(name: string, v: Value, at: Node) {
  const fill = v.kind === "instance" ? (v.scalarValue ?? v) : v;
  if (fill.kind !== "bytes" && fill.kind !== "bytearray")
    return raise("TypeError", name + "() argument 2 must be a byte string of length 1, not " + typeName(v), at);
  if (fill.value.length !== 1)
    return raise(
      "TypeError",
      name +
        "(): argument 2 must be a byte string of length 1, not a " +
        typeName(v) +
        " object of length " +
        fill.value.length,
      at,
    );
  return fill.value;
}

function justify(name: "center" | "ljust" | "rjust" | "zfill") {
  return byteMethod(name, 1, name === "zfill" ? 1 : 2, (run, self, [arg, extra], at) => {
    const target = byteWidth(run, arg!, at);
    const fill = extra ? fillByte(name, extra, at) : " ";
    const text = self.value,
      margin = target - text.length;
    if (margin <= 0) return binaryResult(self, text, true);
    if (name === "zfill") {
      const sign = /^[+-]/.test(text) ? 1 : 0;
      return binaryResult(self, text.slice(0, sign) + repeated("0", margin, at) + text.slice(sign));
    }
    // With an odd margin, CPython puts the extra byte on the left for an odd width.
    const left = name === "ljust" ? 0 : name === "rjust" ? margin : Math.floor(margin / 2) + (margin & target & 1);
    return binaryResult(self, repeated(fill, left, at) + text + repeated(fill, margin - left, at));
  });
}

function expand(text: string, tab: number, at: Node) {
  if (!text.includes("\t")) return text;
  if (tab <= 0) return text.replace(/\t/g, "");
  // Check total size before constructing any padding, even across CR/LF boundaries.
  let size = 0,
    column = 0;
  for (const c of text) {
    const n = c === "\t" ? tab - (column % tab) : 1;
    size += n;
    if (size > MAX_SSIZE) return raise("OverflowError", "result too long", at);
    column = c === "\r" || c === "\n" ? 0 : column + n;
  }
  let start = 0,
    result = "";
  column = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "\t") {
      const n = tab - (column % tab);
      result += text.slice(start, i) + repeated(" ", n, at);
      start = i + 1;
      column += n;
    } else column = text[i] === "\r" || text[i] === "\n" ? 0 : column + 1;
  }
  return result + text.slice(start);
}

export const BYTE_ASCII = {
  isascii: predicate("isascii", (s) => !/[\x80-\uffff]/.test(s)),
  isalpha: predicate("isalpha", (s) => /^[A-Za-z]+$/.test(s)),
  isalnum: predicate("isalnum", (s) => /^[A-Za-z0-9]+$/.test(s)),
  isdigit: predicate("isdigit", (s) => /^[0-9]+$/.test(s)),
  isspace: predicate("isspace", (s) => /^[ \t-\r]+$/.test(s)),
  islower: predicate("islower", (s) => /[a-z]/.test(s) && !/[A-Z]/.test(s)),
  isupper: predicate("isupper", (s) => /[A-Z]/.test(s) && !/[a-z]/.test(s)),
  istitle: predicate("istitle", (s) => /[A-Z]/.test(s) && !/(?:^|[^a-zA-Z])[a-z]|[a-zA-Z][A-Z]/.test(s)),
  upper: change("upper", (s) => s.replace(/[a-z]/g, upper)),
  lower: change("lower", (s) => s.replace(/[A-Z]/g, lower)),
  capitalize: change("capitalize", capitalize),
  title: change("title", (s) => s.replace(/[A-Za-z]+/g, capitalize)),
  swapcase: change("swapcase", (s) => s.replace(/[A-Za-z]/g, (c) => (c < "a" ? lower(c) : upper(c)))),
  center: justify("center"),
  ljust: justify("ljust"),
  rjust: justify("rjust"),
  zfill: justify("zfill"),
  expandtabs: byteMethod(
    "expandtabs",
    0,
    1,
    (run, self, [arg], at, kw) => {
      const size = arg ?? kw.get("tabsize");
      const tab = size ? byteWidth(run, size, at, true) : 8;
      return binaryResult(self, expand(self.value, tab, at));
    },
    "tabsize",
  ),
};
