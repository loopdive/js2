// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10042) Makes each `<pre data-snippet="name.js">` of the page a program of its own that a visitor can edit and run. */
import { Snippet } from "./snippet.js";

for (const code of document.querySelectorAll<HTMLPreElement>("pre[data-snippet]")) {
  const root = document.createElement("div");
  root.style.margin = getComputedStyle(code).margin;
  code.style.margin = "0";
  code.replaceWith(root);
  root.append(code);
  new Snippet(root);
}
