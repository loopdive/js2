// Why a benchmark has no figure. Its error message can be a compiler's whole crash report, so it stays closed until a
// visitor opens it.
import { element } from "./benchmark-bar.js";

export const PROBLEM_STYLE = `
  .failure summary { cursor: pointer; }
  .failure summary:hover { color: var(--fg); }
  .failure pre {
    max-height: 320px; min-width: 24ch; margin: 8px 0 0; overflow: auto; white-space: pre-wrap; overflow-wrap: anywhere;
    font: 12px/1.5 var(--mono, monospace); text-align: left;
    color: var(--fg-faint);
  }
`;

/** `problem` in a few words, with the `error` behind it where there is one. */
export const problemNote = ({ problem, error }) =>
  error ? element("details", "failure", element("summary", "", problem), element("pre", "", error)) : problem;
