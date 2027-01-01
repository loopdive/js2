// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
// URL Pattern Standard, parsing a constructor string.
// Only delimiters outside pattern groups can separate components. Keep the
// raw source slices so the strict component parser sees all the escapes.
const { tokens } = requireBuiltin.library.internalBinding("url_pattern/tokens");
const { special, protocol } = requireBuiltin.library.internalBinding("url_pattern/input");
const { compile } = requireBuiltin.library.internalBinding("url_pattern/component");

function isSpecial(component) {
  return Object.keys(special).some((name) => component.regexp.test(name));
}

function delimiters(text) {
  const stream = tokens(text, true);
  let depth = 0;
  const result = [];
  for (let i = 0; i < stream.length - 1; i++) {
    const { type, value, start } = stream[i];
    if (type === "open") depth++;
    else if (type === "close" && depth) depth--;
    if (depth || !":/#?@[]".includes(value)) continue;
    if (type === "modifier") {
      if (value !== "?" || (i && ["name", "regexp", "close", "star"].includes(stream[i - 1].type))) continue;
    } else if (type !== "char" && type !== "escape" && type !== "invalid") continue;
    result.push({ value, start, end: stream[i + 1].start });
  }
  return result;
}

function authority(result, text, markers, start, end) {
  let brackets = false;
  let colon;
  for (const token of markers) {
    if (token.start < start || token.start >= end) continue;
    if (token.value === "[") brackets = true;
    if (token.value === "]") brackets = false;
    if (token.value === ":" && !brackets && !colon) colon = token;
    if (token.value === "@" && result.username === undefined) {
      result.username = text.slice(start, colon ? colon.start : token.start);
      if (colon) result.password = text.slice(colon.end, token.start);
      colon = undefined;
      start = token.end;
    }
  }
  result.hostname = text.slice(start, colon ? colon.start : end);
  result.port = colon ? text.slice(colon.end, end) : "";
}

module.exports.parseConstructor = function parseConstructor(text, baseURL) {
  const result = { baseURL };
  const markers = delimiters(text);
  const colon = markers.findIndex((token) => token.value === ":");
  let start = 0;
  let standard = false;
  if (colon >= 0) {
    result.protocol = text.slice(0, markers[colon].start);
    standard = isSpecial(compile(result.protocol, protocol, "", false));
    start = markers[colon].end;
    const first = markers[colon + 1];
    const second = markers[colon + 2];
    const slashes =
      first?.start === start && first.value === "/" && second?.start === first.end && second.value === "/";
    if (slashes || standard) {
      if (slashes) start = second.end;
      const end = markers.find((t) => t.start >= start && "/?#".includes(t.value))?.start ?? text.length;
      authority(result, text, markers, start, end);
      start = end;
    } else {
      result.hostname = "";
      result.port = "";
      result.pathname = "";
    }
  } else if (baseURL === undefined) throw new TypeError("Relative pattern without base URL");
  const marker = markers.find((t) => t.start >= start && (t.value === "?" || t.value === "#"));
  const end = marker?.start ?? text.length;
  if (start < end || (colon < 0 && !marker)) result.pathname = text.slice(start, end);
  else if (marker && colon >= 0) result.pathname = standard ? "/" : "";
  if (marker) {
    if (marker.value === "?") {
      const hash = markers.find((t) => t.start >= marker.end && t.value === "#");
      result.search = text.slice(marker.end, hash?.start ?? text.length);
      if (hash) result.hash = text.slice(hash.end);
    } else {
      if (result.pathname !== undefined) result.search = "";
      result.hash = text.slice(marker.end);
    }
  }
  return result;
};
module.exports.isSpecial = isSpecial;
