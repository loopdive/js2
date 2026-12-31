// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
// #10385. The constructor and the component grammar share the URL Pattern Standard's tokens.
// Keep the original offsets for the constructor. An escaped separator can end a component.
const namePattern = /[$_\p{ID_Start}][$\u200c\u200d\p{ID_Continue}]*/uy;
const symbolTypes = { __proto__: null, "{": "open", "}": "close", "+": "modifier", "?": "modifier", "*": "star" };

function regexpEnd(text, start) {
  let depth = 1;
  if (text[start + 1] === "?") return -1;
  for (let i = start + 1; i < text.length; i++) {
    if (text.charCodeAt(i) > 127) return -1;
    if (text[i] === "\\") {
      if (++i === text.length || text.charCodeAt(i) > 127) return -1;
    } else if (text[i] === "(") {
      // Only the outer parentheses may capture a group for the URL component.
      if (text[i + 1] !== "?") return -1;
      depth++;
    } else if (text[i] === ")" && --depth === 0) {
      return i === start + 1 ? -1 : i;
    }
  }
  return -1;
}

module.exports.tokens = function tokens(text, lenient) {
  const result = [];
  let i = 0;
  while (i < text.length) {
    const start = i;
    let value = text[i++];
    let type = symbolTypes[value] ?? "char";
    if (value === "\\") {
      if (i === text.length) type = "invalid";
      else {
        value = text[i++];
        type = "escape";
      }
    } else if (value === ":") {
      namePattern.lastIndex = i;
      const name = namePattern.exec(text);
      if (name === null) type = "invalid";
      else {
        type = "name";
        value = name[0];
        i += value.length;
      }
    } else if (value === "(") {
      const end = regexpEnd(text, start);
      if (end < 0) type = "invalid";
      else {
        type = "regexp";
        value = text.slice(i, end);
        i = end + 1;
      }
    }
    if (!lenient && type === "invalid") throw new TypeError("Invalid pattern token");
    result.push({ type, value, start });
  }
  result.push({ type: "end", value: "", start: i });
  return result;
};

module.exports.escapePattern = (value) => value.replace(/[+*?:{}()\\]/g, "\\$&");
