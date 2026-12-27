// Colours the source texts on the pages under /demos/: marks comments, texts, numbers, keywords and names of calls.
import { element } from "./element.js";

const words = (list) => `\\b(?:${list.trim().split(/\s+/).join("|")})\\b`;

const SCRIPT_KEYWORDS = words(`
  as async await break case catch class const continue default delete do else export extends false finally for from
  function get if implements import in instanceof interface let new null of private public readonly return set static
  super switch this throw true try type typeof undefined var void while yield`);
const PYTHON_KEYWORDS = words(`
  False None True and as assert async await break class continue def del elif else except finally for from global if
  import in is lambda nonlocal not or pass raise return self try while with yield`);

const NUMBER = String.raw`\b0[xX][\da-fA-F_]+n?\b|\b\d[\d_]*(?:\.\d+)?(?:[eE][-+]?\d+)?n?\b`;
const CALL = String.raw`\b[A-Za-z_$][\w$]*(?=\()`;
const TEXT = String.raw`"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'`;

/** For each language the kinds of its parts, the first that fits first: `[class name, pattern]`. */
const SCRIPT = [
  ["comment", String.raw`\/\/[^\n]*|\/\*[\s\S]*?\*\/`],
  ["text", `${TEXT}|${String.raw`\x60(?:\\.|[^\\\x60])*\x60`}`],
  ["number", NUMBER],
  // The name of a property is none.
  ["keyword", String.raw`(?<!\.)${SCRIPT_KEYWORDS}`],
  ["call", CALL],
];
const LANGUAGES = {
  js: SCRIPT,
  ts: SCRIPT,
  py: [
    ["comment", String.raw`#[^\n]*`],
    ["text", String.raw`\b[bfru]{0,2}(?:"""[\s\S]*?"""|'''[\s\S]*?'''|${TEXT})|"""[\s\S]*?"""|'''[\s\S]*?'''|${TEXT}`],
    ["number", NUMBER],
    ["keyword", String.raw`(?<!\.)${PYTHON_KEYWORDS}|@[\w.]+`],
    ["call", CALL],
  ],
  wat: [
    ["comment", String.raw`;;[^\n]*|\(;[\s\S]*?;\)`],
    ["text", TEXT],
    ["call", String.raw`\$[^\s()]+`],
    ["keyword", String.raw`(?<=\()[a-z][\w.]*`],
    ["number", String.raw`(?<![\w.])-?(?:0x[\da-f_]+|\d[\d_]*(?:\.\d+)?(?:e[-+]?\d+)?)(?![\w.])`],
  ],
};

/** `text` as nodes for a `<pre>`. `language` is a file extension; the text of an unknown one stays as it is. */
export function highlighted(text, language) {
  const kinds = LANGUAGES[language];
  if (!kinds) return [text];
  const pattern = new RegExp(kinds.map(([, each]) => `(${each})`).join("|"), "g");
  const nodes = [];
  let end = 0;
  for (const match of text.matchAll(pattern)) {
    const kind = kinds[match.slice(1).findIndex((part) => part !== undefined)][0];
    nodes.push(text.slice(end, match.index), element("span", { className: `code-${kind}`, textContent: match[0] }));
    end = match.index + match[0].length;
  }
  return [...nodes, text.slice(end)];
}
