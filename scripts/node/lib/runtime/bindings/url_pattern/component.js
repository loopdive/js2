// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
// URL Pattern Standard, parsing pattern strings and serializing the same parts as a regexp and as a pattern.
const { tokens, escapePattern } = requireBuiltin.library.internalBinding("url_pattern/tokens");
const escapeRegexp = (value) => value.replace(/[.+*?^$(){}[\]|/\\]/g, "\\$&");
const startsNamePart = (value) => /^[$\u200c\u200d\p{ID_Continue}]/u.test(value);

function partsOf(text, encode, segment, prefixChar) {
  const stream = tokens(text, false);
  let index = 0;
  let unnamed = 0;
  let pending = "";
  const parts = [];
  const names = new Set();
  const take = (type) => (stream[index].type === type ? stream[index++].value : "");
  const literal = () => {
    let value = "";
    while (stream[index].type === "char" || stream[index].type === "escape") value += stream[index++].value;
    return value;
  };
  const flush = () => {
    if (pending !== "") parts.push({ type: "fixed", value: encode(pending), modifier: "" });
    pending = "";
  };
  while (stream[index].type !== "end") {
    const grouped = take("open") !== "";
    let prefix = grouped ? literal() : take("char");
    const name = take("name");
    const regexp = take("regexp") || (!name ? take("star") : "");
    if (!grouped && !name && !regexp) {
      const value = prefix || take("escape");
      if (!value) throw new TypeError("Unexpected token");
      pending += value;
      continue;
    }
    const suffix = grouped ? literal() : "";
    if (grouped && !take("close")) throw new TypeError("Unclosed group");
    const modifier = take("modifier") || take("star");
    if (!name && !regexp) {
      if (!modifier) pending += prefix;
      else {
        flush();
        if (prefix) parts.push({ type: "fixed", value: encode(prefix), modifier });
      }
      continue;
    }
    if (!grouped && prefix !== prefixChar) {
      pending += prefix;
      prefix = "";
    }
    flush();
    const key = name || String(unnamed++);
    if (names.has(key)) throw new TypeError("Duplicate group name");
    names.add(key);
    const value = regexp === "*" ? ".*" : regexp || segment;
    const type = value === segment ? "segment" : value === ".*" ? "wildcard" : "regexp";
    parts.push({ type, name: key, named: !!name, value, prefix: encode(prefix), suffix: encode(suffix), modifier });
  }
  flush();
  return parts;
}

/** In a repeated capture the separators between repetitions are part of the match. */
function expression(part) {
  const { value, modifier } = part;
  if (part.type === "fixed") {
    const escaped = escapeRegexp(value);
    return modifier ? "(?:" + escaped + ")" + modifier : escaped;
  }
  const prefix = escapeRegexp(part.prefix);
  const suffix = escapeRegexp(part.suffix);
  const repeated = modifier === "+" || modifier === "*";
  if (!prefix && !suffix) return repeated ? "((?:" + value + ")" + modifier + ")" : "(" + value + ")" + modifier;
  if (!repeated) return "(?:" + prefix + "(" + value + ")" + suffix + ")" + modifier;
  const item = "(?:" + value + ")";
  const body = item + "(?:" + suffix + prefix + item + ")*";
  return "(?:" + prefix + "(" + body + ")" + suffix + ")" + (modifier === "*" ? "?" : "");
}

function patternPart(part, previous, next, prefixChar) {
  const { type, value, modifier, named, prefix, suffix } = part;
  if (type === "fixed") {
    const escaped = escapePattern(value);
    return modifier ? "{" + escaped + "}" + modifier : escaped;
  }
  // Braces prevent an adjacent name, prefix or regexp from changing the meaning on a second parse.
  let braces = !!suffix || (!!prefix && prefix !== prefixChar);
  if (!braces && named && type === "segment" && !modifier && next && !next.prefix && !next.suffix)
    braces = next.type === "fixed" ? startsNamePart(next.value) : !next.named;
  if (!prefix && prefixChar && previous?.type === "fixed" && previous.value.endsWith(prefixChar)) braces = true;
  let text = escapePattern(prefix);
  if (named) text += ":" + part.name;
  if (
    type === "wildcard" &&
    !named &&
    (!previous || previous.type === "fixed" || previous.modifier || braces || prefix)
  )
    text += "*";
  else if (type !== "segment" || !named) text += "(" + value + ")";
  if (type === "segment" && named && startsNamePart(suffix)) text += "\\";
  text += escapePattern(suffix);
  return (braces ? "{" + text + "}" : text) + modifier;
}

module.exports.compile = function compile(text, encode, delimiter, ignoreCase) {
  const prefix = delimiter === "/" ? "/" : "";
  const segment = "[^" + escapeRegexp(delimiter) + "]+?";
  const parts = partsOf(text, encode, segment, prefix);
  let source = "^";
  let pattern = "";
  let hasRegExpGroups = false;
  const names = [];
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    source += expression(part);
    pattern += patternPart(part, parts[i - 1], parts[i + 1], prefix);
    if (part.type !== "fixed") names.push(part.name);
    if (part.type === "regexp") hasRegExpGroups = true;
  }
  return { regexp: new RegExp(source + "$", ignoreCase ? "isv" : "sv"), pattern, names, hasRegExpGroups };
};
