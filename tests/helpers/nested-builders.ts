// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
export const render = `
function render(x) {
  var text = "", i, part;
  if (typeof x === "string" || typeof x === "number") text += x;
  else if (typeof x === "object") {
    if (Array.isArray(x)) {
      var n = x.length;
      for (i = 0; i < n; i++) x[i] && (part = render(x[i])) && (text && (text += "|"), text += part);
    } else for (part in x) x[part] && (text && (text += " "), text += part);
  }
  return text;
}
`;
export const join = `
function join() {
  var x, piece, i = 0, text = "", n = arguments.length;
  for (; i < n; i++) (x = arguments[i]) && (piece = render(x)) && (text && (text += " / "), text += piece);
  return text;
}
`;
