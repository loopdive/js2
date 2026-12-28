import "monaco-editor/esm/vs/basic-languages/javascript/javascript.contribution.js";
import "monaco-editor/esm/vs/basic-languages/typescript/typescript.contribution.js";
import * as monaco from "monaco-editor/esm/vs/editor/editor.api.js";
import editorWorker from "monaco-editor/esm/vs/editor/editor.worker?worker";
import {
  typescriptDefaults,
  javascriptDefaults,
  ScriptTarget as MonacoScriptTarget,
  ModuleKind as MonacoModuleKind,
  ModuleResolutionKind as MonacoModuleResolutionKind,
} from "monaco-editor/esm/vs/language/typescript/monaco.contribution.js";
import tsWorker from "monaco-editor/esm/vs/language/typescript/ts.worker?worker";
import * as ts from "typescript";
import { isPythonFile } from "../../src/compiler/python-files.js";
import type { CompileResult } from "../../src/index.js";
import { renderBackendSwitch, selectedBackend } from "./backend-switch.js";
import { instantiateStandalone, mainAnswer, type StandaloneInstance, usesDevice } from "./standalone-embedder.js";
import { WasmTreemap, formatSize, parseWasm, parseWasmSpans, SECTION_COLORS } from "./wasm-treemap.js";
import type { WasmData, WasmSection, WasmFunctionBody, ByteSpan } from "./wasm-treemap.js";
import { LayoutManager, clearSavedLayout, getDefaultLayout, getMobileDefaultLayout } from "./layout.js";
import { AstExplorer } from "./ast-explorer.js";
import type { SizeMessage } from "./compiler-worker.js";
import { BuildWorker } from "./build-worker.js";
import { LiveEdits } from "./live-build.js";
import { bindNewFile } from "./new-file.js";
import { sceneSource } from "./scene-source.js";
import { ScenePreview } from "./scene-preview.js";
import { graphicsDevice } from "./browser-device.js";
import { deviceFor, runNote } from "./graphics-device.js";
import {
  benchmarkExample,
  type Example,
  EXAMPLE_GROUPS,
  exampleName,
  type ExampleGroup,
  loadExample,
  nameInGroup,
  sceneFor,
} from "./examples.js";
import { gzipSize } from "./gzip-size.js";
import { isNodeProgram, runNodeProgram } from "./node-programs.js";
import { ignoreClipboardCancellations } from "./monaco-cancellations.js";
import type { SizeRequest } from "./optimized-build.js";
import { measureOptimizedBuild, pauseMeasuring, resumeMeasuring, stopMeasuring } from "./optimized-size.js";
import { optimizeInWorker } from "./optimizer.js";
import { EditorProgram } from "./program.js";
import { linkedProgram } from "./program-link.js";
import { PythonPrompt } from "./python-prompt.js";
import { eraseTypesPreservingOffsets } from "./ts-erase-types.js";
import DEFAULT_SOURCE from "./examples/dom/calendar.ts?raw";

const rawEquivTestModules = import.meta.glob(
  ["../../tests/equivalence/**/*.test.ts", "../../tests/ts-wasm-equivalence.test.ts"],
  {
    query: "?raw",
    import: "default",
  },
);

function isPagesPlaygroundPath(): boolean {
  return /\/playground(?:\/index\.html)?\/?$/.test(window.location.pathname);
}

function resolveSiteLink(path: string): string {
  const relativePath = !prefersStaticPlaygroundData && isPagesPlaygroundPath() ? `../${path}` : `./${path}`;
  return new URL(relativePath, window.location.href).toString();
}

ignoreClipboardCancellations();

self.MonacoEnvironment = {
  getWorker(_workerId: string, label: string) {
    if (label === "typescript" || label === "javascript") {
      return new tsWorker();
    }
    return new editorWorker();
  },
};

typescriptDefaults.setCompilerOptions({
  target: MonacoScriptTarget.ESNext,
  module: MonacoModuleKind.ESNext,
  moduleResolution: MonacoModuleResolutionKind.NodeJs,
  allowImportingTsExtensions: true,
  allowNonTsExtensions: true,
  strict: true,
});

javascriptDefaults.setCompilerOptions({
  target: MonacoScriptTarget.ESNext,
  module: MonacoModuleKind.ESNext,
  moduleResolution: MonacoModuleResolutionKind.NodeJs,
  allowImportingTsExtensions: true,
  allowNonTsExtensions: true,
  checkJs: true,
});

// ─── Cursor Dark theme ──────────────────────────────────────────────────
monaco.editor.defineTheme("cursor-dark", {
  base: "vs-dark",
  inherit: true,
  rules: [
    { token: "", foreground: "cccccc", background: "181818" },
    { token: "comment", foreground: "6a9955" },
    { token: "keyword", foreground: "569cd6" },
    { token: "keyword.instruction", foreground: "dcdcaa" },
    { token: "keyword.control", foreground: "c586c0" },
    { token: "string", foreground: "ce9178" },
    { token: "number", foreground: "b5cea8" },
    { token: "type", foreground: "4ec9b0" },
    { token: "variable", foreground: "9cdcfe" },
    { token: "delimiter.parenthesis", foreground: "ffd700" },
  ],
  colors: {
    "editor.background": "#181818",
    "editor.foreground": "#cccccc",
    "editor.lineHighlightBackground": "#1f1f1f",
    "editor.selectionBackground": "#264f78",
    "editor.inactiveSelectionBackground": "#3a3d41",
    "editorLineNumber.foreground": "#5a5a5a",
    "editorLineNumber.activeForeground": "#cccccc",
    "editorCursor.foreground": "#aeafad",
    "editorWhitespace.foreground": "#3b3b3b",
    "editorIndentGuide.background": "#404040",
    "editorWidget.background": "#1f1f1f",
    "editorWidget.border": "#2b2b2b",
    "input.background": "#1f1f1f",
    "input.border": "#2b2b2b",
    "scrollbarSlider.background": "#4e4e4e40",
    "scrollbarSlider.hoverBackground": "#4e4e4e80",
    "scrollbarSlider.activeBackground": "#4e4e4ea0",
  },
});

// ─── Register languages ─────────────────────────────────────────────────
monaco.languages.register({ id: "text" });
monaco.languages.register({ id: "wat" });
monaco.languages.setMonarchTokensProvider("wat", {
  keywords: [
    "module",
    "func",
    "type",
    "param",
    "result",
    "local",
    "global",
    "import",
    "export",
    "memory",
    "data",
    "table",
    "elem",
    "start",
    "mut",
    "offset",
    "block",
    "loop",
    "if",
    "then",
    "else",
    "end",
    "struct",
    "array",
    "field",
    "rec",
    "sub",
    "ref",
    "null",
  ],
  typeKeywords: ["i32", "i64", "f32", "f64", "funcref", "externref", "anyref", "eqref", "i31ref"],
  instructions: [
    "call",
    "call_indirect",
    "return",
    "br",
    "br_if",
    "br_table",
    "drop",
    "select",
    "unreachable",
    "nop",
    "local\\.get",
    "local\\.set",
    "local\\.tee",
    "global\\.get",
    "global\\.set",
    "i32\\.const",
    "i64\\.const",
    "f32\\.const",
    "f64\\.const",
    "i32\\.add",
    "i32\\.sub",
    "i32\\.mul",
    "i32\\.div_s",
    "i32\\.div_u",
    "i32\\.rem_s",
    "i32\\.rem_u",
    "i32\\.and",
    "i32\\.or",
    "i32\\.xor",
    "i32\\.shl",
    "i32\\.shr_s",
    "i32\\.shr_u",
    "i32\\.eq",
    "i32\\.ne",
    "i32\\.lt_s",
    "i32\\.lt_u",
    "i32\\.gt_s",
    "i32\\.gt_u",
    "i32\\.le_s",
    "i32\\.le_u",
    "i32\\.ge_s",
    "i32\\.ge_u",
    "i32\\.eqz",
    "i32\\.wrap_i64",
    "i32\\.trunc_f64_s",
    "i64\\.extend_i32_s",
    "i64\\.extend_i32_u",
    "f64\\.add",
    "f64\\.sub",
    "f64\\.mul",
    "f64\\.div",
    "f64\\.neg",
    "f64\\.abs",
    "f64\\.ceil",
    "f64\\.floor",
    "f64\\.sqrt",
    "f64\\.eq",
    "f64\\.ne",
    "f64\\.lt",
    "f64\\.gt",
    "f64\\.le",
    "f64\\.ge",
    "f64\\.convert_i32_s",
    "f64\\.convert_i32_u",
    "f64\\.promote_f32",
    "i32\\.load",
    "i32\\.store",
    "f64\\.load",
    "f64\\.store",
    "struct\\.new",
    "struct\\.new_default",
    "struct\\.get",
    "struct\\.get_s",
    "struct\\.get_u",
    "struct\\.set",
    "array\\.new",
    "array\\.new_default",
    "array\\.new_fixed",
    "array\\.get",
    "array\\.get_s",
    "array\\.get_u",
    "array\\.set",
    "array\\.len",
    "ref\\.test",
    "ref\\.test_null",
    "ref\\.cast",
    "ref\\.cast_null",
    "ref\\.null",
    "ref\\.is_null",
    "ref\\.func",
  ],
  tokenizer: {
    root: [
      [/;;.*$/, "comment"],
      [/\(;/, "comment", "@blockComment"],
      [/"[^"]*"/, "string"],
      [/\$[\w.$]+/, "variable"],
      { include: "@instructions" },
      [/\b(?:i32|i64|f32|f64|funcref|externref|anyref|eqref|i31ref)\b/, "type"],
      [
        /\b(?:module|func|type|param|result|local|global|import|export|memory|data|table|elem|start|mut|offset|block|loop|if|then|else|end|struct|array|field|rec|sub|ref|null)\b/,
        "keyword",
      ],
      [/-?(?:0x[\da-fA-F_]+|\d[\d_]*(?:\.\d[\d_]*)?)/, "number"],
      [/[()]/, "delimiter.parenthesis"],
    ],
    instructions: [
      [/\b(?:call_indirect|call|return|br_table|br_if|br|drop|select|unreachable|nop)\b/, "keyword.instruction"],
      [/\b(?:local|global|i32|i64|f32|f64|struct|array|ref)\.[a-z_]+\b/, "keyword.instruction"],
    ],
    blockComment: [
      [/[^(;]+/, "comment"],
      [/;\)/, "comment", "@pop"],
      [/./, "comment"],
    ],
  },
});

// ─── WAT hover documentation ────────────────────────────────────────────

const WAT_KEYWORD_DOCS: Record<string, { brief: string; url?: string }> = {
  // Value types
  i32: { brief: "32-bit integer", url: "https://developer.mozilla.org/en-US/docs/WebAssembly/Reference/Types/i32" },
  i64: { brief: "64-bit integer", url: "https://developer.mozilla.org/en-US/docs/WebAssembly/Reference/Types/i64" },
  f32: {
    brief: "32-bit IEEE 754 float",
    url: "https://developer.mozilla.org/en-US/docs/WebAssembly/Reference/Types/f32",
  },
  f64: {
    brief: "64-bit IEEE 754 float",
    url: "https://developer.mozilla.org/en-US/docs/WebAssembly/Reference/Types/f64",
  },
  funcref: {
    brief: "Nullable reference to a function",
    url: "https://developer.mozilla.org/en-US/docs/WebAssembly/Understanding_the_text_format#reference_types",
  },
  externref: {
    brief: "Opaque host reference — JS object, DOM node, etc.",
    url: "https://developer.mozilla.org/en-US/docs/WebAssembly/Understanding_the_text_format#reference_types",
  },
  anyref: { brief: "Reference to any GC-managed value" },
  eqref: { brief: "Reference supporting structural equality" },
  i31ref: { brief: "Unboxed 31-bit integer reference" },
  // Module structure
  module: {
    brief: "Top-level container for all definitions",
    url: "https://developer.mozilla.org/en-US/docs/WebAssembly/Understanding_the_text_format",
  },
  func: { brief: "Function definition or reference" },
  type: { brief: "Reusable function type signature" },
  param: { brief: "Function parameter" },
  result: { brief: "Function return type" },
  local: { brief: "Local variable, scoped to the function" },
  global: { brief: "Global variable, accessible from all functions" },
  import: { brief: "Import from the host environment" },
  export: { brief: "Export to the host environment" },
  memory: {
    brief: "Linear memory — resizable byte buffer (64KB pages)",
    url: "https://developer.mozilla.org/en-US/docs/WebAssembly/Understanding_the_text_format#webassembly_memory",
  },
  data: { brief: "Initialize a region of linear memory" },
  table: {
    brief: "Typed array of references for indirect calls",
    url: "https://developer.mozilla.org/en-US/docs/WebAssembly/Understanding_the_text_format#webassembly_tables",
  },
  elem: { brief: "Initialize table entries with references" },
  start: { brief: "Function called automatically on instantiation" },
  mut: { brief: "Marks a global as mutable (default is immutable)" },
  offset: { brief: "Memory or table initialization offset" },
  // Control flow
  block: {
    brief: "Structured forward-jump target",
    url: "https://developer.mozilla.org/en-US/docs/WebAssembly/Reference/Control_flow/block",
  },
  loop: {
    brief: "Structured backward-jump target",
    url: "https://developer.mozilla.org/en-US/docs/WebAssembly/Reference/Control_flow/loop",
  },
  if: {
    brief: "Pop i32, execute then-branch if non-zero",
    url: "https://developer.mozilla.org/en-US/docs/WebAssembly/Reference/Control_flow/if...else",
  },
  then: { brief: "True branch of an if" },
  else: { brief: "False branch of an if" },
  end: { brief: "End of block, loop, if, or function body" },
  // GC
  struct: { brief: "Fixed-layout product type (GC proposal)" },
  array: { brief: "Variable-length sequence type (GC proposal)" },
  field: { brief: "Struct field declaration" },
  rec: { brief: "Recursive type group" },
  sub: { brief: "Subtype declaration" },
  ref: { brief: "Reference type constructor" },
  null: { brief: "Null reference constant" },
};

/** Describe a dotted instruction like i32.add, local.get, etc. */
function describeWatInstruction(token: string): { brief: string; url?: string } | null {
  if (WAT_KEYWORD_DOCS[token]) return WAT_KEYWORD_DOCS[token];

  // local.get/set/tee
  const lm = token.match(/^local\.(get|set|tee)$/);
  if (lm)
    return {
      get: { brief: "Push local variable onto the stack" },
      set: { brief: "Pop and store into local variable" },
      tee: { brief: "Copy top of stack into local (keep on stack)" },
    }[lm[1]]!;
  // global.get/set
  const gm = token.match(/^global\.(get|set)$/);
  if (gm)
    return gm[1] === "get" ? { brief: "Push global value onto the stack" } : { brief: "Pop and store into global" };

  // type.const
  if (/^(i32|i64|f32|f64)\.const$/.test(token)) return { brief: `Push a constant ${token.split(".")[0]} value` };

  // memory.size/grow/fill/copy
  if (token === "memory.size") return { brief: "Push current memory size in 64KB pages" };
  if (token === "memory.grow") return { brief: "Grow memory by N pages, push old size (or -1)" };
  if (token === "memory.fill") return { brief: "Fill memory region with a byte value" };
  if (token === "memory.copy") return { brief: "Copy memory region to another" };

  // Simple instructions
  const simple: Record<string, string> = {
    call: "Call function directly by name/index",
    call_indirect: "Call function from table by runtime index",
    return: "Return from the current function",
    br: "Unconditional branch to label",
    br_if: "Branch to label if top of stack is non-zero",
    br_table: "Branch by index into a label table",
    drop: "Pop and discard top stack value",
    select: "Pop i32 condition, keep one of two values",
    unreachable: "Trap — signals dead code",
    nop: "No operation",
  };
  if (simple[token]) return { brief: simple[token] };

  // Dotted instructions: type.op
  const dm = token.match(/^(i32|i64|f32|f64)\.(\w+)$/);
  if (!dm) {
    // struct/array/ref ops
    const gcOps: Record<string, string> = {
      "struct.new": "Allocate struct, pop fields from stack",
      "struct.new_default": "Allocate struct with default values",
      "struct.get": "Read struct field",
      "struct.get_s": "Read struct field, sign-extend",
      "struct.get_u": "Read struct field, zero-extend",
      "struct.set": "Write struct field",
      "array.new": "Allocate array, fill with stack value",
      "array.new_default": "Allocate array with defaults",
      "array.new_fixed": "Allocate array from N stack values",
      "array.get": "Read array element",
      "array.get_s": "Read array element, sign-extend",
      "array.get_u": "Read array element, zero-extend",
      "array.set": "Write array element",
      "array.len": "Push array length",
      "ref.null": "Push null reference",
      "ref.is_null": "Test if reference is null → i32",
      "ref.func": "Push reference to a function",
      "ref.test": "Test reference type → i32",
      "ref.cast": "Cast reference (trap on mismatch)",
    };
    return gcOps[token] ? { brief: gcOps[token] } : null;
  }

  const [, ty, op] = dm;
  // Binary arithmetic
  const bin: Record<string, string> = {
    add: "Add",
    sub: "Subtract",
    mul: "Multiply",
    div_s: "Signed divide",
    div_u: "Unsigned divide",
    div: "Divide",
    rem_s: "Signed remainder",
    rem_u: "Unsigned remainder",
    and: "Bitwise AND",
    or: "Bitwise OR",
    xor: "Bitwise XOR",
    shl: "Shift left",
    shr_s: "Arithmetic shift right",
    shr_u: "Logical shift right",
    rotl: "Rotate left",
    rotr: "Rotate right",
    min: "Minimum",
    max: "Maximum",
    copysign: "Copy sign",
  };
  if (bin[op]) return { brief: `${bin[op]} — pop two ${ty}, push result` };

  // Comparison
  const cmp: Record<string, string> = {
    eq: "Equal",
    ne: "Not equal",
    lt_s: "Less (signed)",
    lt_u: "Less (unsigned)",
    lt: "Less than",
    gt_s: "Greater (signed)",
    gt_u: "Greater (unsigned)",
    gt: "Greater than",
    le_s: "≤ (signed)",
    le_u: "≤ (unsigned)",
    le: "≤",
    ge_s: "≥ (signed)",
    ge_u: "≥ (unsigned)",
    ge: "≥",
  };
  if (cmp[op]) return { brief: `${cmp[op]} — pop two ${ty}, push i32 (0 or 1)` };

  // Unary
  const un: Record<string, string> = {
    eqz: "Is zero? → push i32",
    clz: "Count leading zeros",
    ctz: "Count trailing zeros",
    popcnt: "Count set bits",
    neg: "Negate",
    abs: "Absolute value",
    ceil: "Round up",
    floor: "Round down",
    trunc: "Round toward zero",
    nearest: "Round to nearest even",
    sqrt: "Square root",
  };
  if (un[op]) return { brief: un[op] };

  // Conversion
  const conv: Record<string, string> = {
    wrap_i64: "Truncate i64 → i32 (low 32 bits)",
    extend_i32_s: "Sign-extend i32 → i64",
    extend_i32_u: "Zero-extend i32 → i64",
    trunc_f32_s: "Truncate f32 → signed int",
    trunc_f32_u: "Truncate f32 → unsigned int",
    trunc_f64_s: "Truncate f64 → signed int",
    trunc_f64_u: "Truncate f64 → unsigned int",
    convert_i32_s: "Convert signed i32 → float",
    convert_i32_u: "Convert unsigned i32 → float",
    convert_i64_s: "Convert signed i64 → float",
    convert_i64_u: "Convert unsigned i64 → float",
    demote_f64: "f64 → f32 (lossy)",
    promote_f32: "f32 → f64",
    reinterpret_i32: "Reinterpret i32 bits as f32",
    reinterpret_i64: "Reinterpret i64 bits as f64",
    reinterpret_f32: "Reinterpret f32 bits as i32",
    reinterpret_f64: "Reinterpret f64 bits as i64",
    extend8_s: "Sign-extend low 8 bits",
    extend16_s: "Sign-extend low 16 bits",
    trunc_sat_f32_s: "Saturating truncate f32 → signed int",
    trunc_sat_f32_u: "Saturating truncate f32 → unsigned int",
    trunc_sat_f64_s: "Saturating truncate f64 → signed int",
    trunc_sat_f64_u: "Saturating truncate f64 → unsigned int",
  };
  if (conv[op]) return { brief: conv[op] };

  // Load/store
  const mem: Record<string, string> = {
    load: "Load from memory",
    load8_s: "Load 8-bit, sign-extend",
    load8_u: "Load 8-bit, zero-extend",
    load16_s: "Load 16-bit, sign-extend",
    load16_u: "Load 16-bit, zero-extend",
    load32_s: "Load 32-bit, sign-extend",
    load32_u: "Load 32-bit, zero-extend",
    store: "Store to memory",
    store8: "Store low 8 bits",
    store16: "Store low 16 bits",
    store32: "Store low 32 bits",
  };
  if (mem[op]) return { brief: `${mem[op]} (${ty})` };

  return null;
}

/** Extract the full dotted token (e.g. "i32.add") at a cursor column. */
function getWatTokenAt(line: string, col: number): string {
  const idx = col - 1;
  let start = idx,
    end = idx;
  while (start > 0 && /[\w.]/.test(line[start - 1])) start--;
  while (end < line.length && /[\w.]/.test(line[end])) end++;
  return line.slice(start, end);
}

/** Describe a WAT line in plain English. */
function describeWatLine(lineText: string): string | null {
  const t = lineText.trim();
  if (!t || t.startsWith(";;") || t === ")" || t === "(module") return null;

  // Type definition
  const typeM = t.match(/^\(type\s+(\$\S+)\s+\(func\s*(.*)\)\s*\)?/);
  if (typeM) {
    const ps = [...typeM[2].matchAll(/\(param\s+(?:\$\S+\s+)?(\w+)\)/g)].map((m) => m[1]);
    const rs = [...typeM[2].matchAll(/\(result\s+(\w+)\)/g)].map((m) => m[1]);
    return `Type **${typeM[1]}** — signature (${ps.join(", ") || "∅"}) → ${rs.join(", ") || "void"}`;
  }

  // Function definition
  const funcM = t.match(/^\(func\s+(\$\S+)/);
  if (funcM) {
    const ps = [...t.matchAll(/\(param\s+(?:\$\S+\s+)?(\w+)\)/g)].map((m) => m[1]);
    const rs = [...t.matchAll(/\(result\s+(\w+)\)/g)].map((m) => m[1]);
    return `Function **${funcM[1]}**(${ps.join(", ")})${rs.length ? " → " + rs.join(", ") : ""}`;
  }

  // Import
  const impM = t.match(/^\(import\s+"([^"]+)"\s+"([^"]+)"/);
  if (impM) {
    const kind = t.match(/\((func|memory|table|global)\s/);
    return `Import ${kind?.[1] || ""} **"${impM[2]}"** from **"${impM[1]}"**`;
  }

  // Export
  const expM = t.match(/^\(export\s+"([^"]+)"\s+\((func|memory|table|global)\s+(\$?\S+)\s*\)/);
  if (expM) return `Export ${expM[2]} **${expM[3]}** as **"${expM[1]}"**`;

  // Memory
  const memM = t.match(/^\(memory\s+(?:(\$\S+)\s+)?(\d+)/);
  if (memM) {
    const p = parseInt(memM[2]);
    return `Linear memory${memM[1] ? " **" + memM[1] + "**" : ""} — ${p} page${p !== 1 ? "s" : ""} (${p * 64}KB)`;
  }

  // Global
  const gloM = t.match(/^\(global\s+(\$\S+)\s+\(?(mut\s+)?(\w+)\)?/);
  if (gloM) return `Global **${gloM[1]}** — ${gloM[2] ? "mutable " : ""}${gloM[3]}`;

  // Table
  const tabM = t.match(/^\(table\s+(?:(\$\S+)\s+)?(\d+)\s+(\w+)/);
  if (tabM) return `Table${tabM[1] ? " **" + tabM[1] + "**" : ""} — ${tabM[2]} ${tabM[3]} slots`;

  // Data
  if (/^\(data\b/.test(t)) {
    const off = t.match(/\((?:i32|i64)\.const\s+(\d+)\)/);
    return `Data segment${off ? " at offset " + off[1] : ""}`;
  }

  // Elem
  if (/^\(elem\b/.test(t)) return "Element segment — initializes table entries";

  // Start
  const startM = t.match(/^\(start\s+(\$?\S+)/);
  if (startM) return `Start function **${startM[1]}** — runs on instantiation`;

  // Local declaration
  const locM = t.match(/^\(local\s+(\$\S+)\s+(\w+)/);
  if (locM) return `Local variable **${locM[1]}** : ${locM[2]}`;

  // Instruction lines: extract instruction + operands for a richer description
  const instrM = t.match(/^([\w.]+)\s*(.*)/);
  if (instrM) {
    const instr = instrM[1];
    const operands = instrM[2].replace(/\)$/, "").trim();
    const doc = describeWatInstruction(instr);
    if (doc) {
      if (operands) return `\`${instr}\` ${operands} — ${doc.brief}`;
      return `\`${instr}\` — ${doc.brief}`;
    }
  }

  return null;
}

/** Find a function's name and signature in the WAT model by $name. */
function findWatFuncSignature(
  watModel: monaco.editor.ITextModel,
  funcName: string,
): { params: string[]; results: string[] } | null {
  const lineCount = watModel.getLineCount();
  const escaped = funcName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(`\\(func\\s+${escaped}(?:\\s|\\()`);
  for (let i = 1; i <= lineCount; i++) {
    const text = watModel.getLineContent(i);
    if (!re.test(text)) continue;
    const params = [...text.matchAll(/\(param\s+(?:\$\S+\s+)?(\w+)\)/g)].map((m) => m[1]);
    const results = [...text.matchAll(/\(result\s+(\w+)\)/g)].map((m) => m[1]);
    return { params, results };
  }
  return null;
}

/** Resolve a type index or $name to its signature from the WAT model. */
function resolveWatType(watModel: monaco.editor.ITextModel, operand: string): string | null {
  const lineCount = watModel.getLineCount();
  if (operand.startsWith("$")) {
    // Named type: find (type $name ...)
    const escaped = operand.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const re = new RegExp(`\\(type\\s+${escaped}\\s`);
    for (let i = 1; i <= lineCount; i++) {
      const text = watModel.getLineContent(i);
      if (!re.test(text)) continue;
      return extractTypeSig(text);
    }
  } else {
    // Numeric index: count (type ...) definitions
    const idx = parseInt(operand);
    if (isNaN(idx)) return null;
    let count = 0;
    for (let i = 1; i <= lineCount; i++) {
      const text = watModel.getLineContent(i).trim();
      if (/^\(type\s/.test(text)) {
        if (count === idx) return extractTypeSig(text);
        count++;
      }
    }
  }
  return null;
}

function extractTypeSig(typeLineText: string): string {
  const params = [...typeLineText.matchAll(/\(param\s+(?:\$\S+\s+)?(\w+)\)/g)].map((m) => m[1]);
  const results = [...typeLineText.matchAll(/\(result\s+(\w+)\)/g)].map((m) => m[1]);
  const nameM = typeLineText.match(/\(type\s+(\$\S+)/);
  const name = nameM ? `**${nameM[1]}**` : "type";
  const ret = results.length ? " → " + results.join(", ") : "";
  return `${name}(${params.join(", ")})${ret}`;
}

/** Resolve a call target (numeric index or $name) to function name + signature. */
function resolveCallTarget(watModel: monaco.editor.ITextModel, operand: string): string | null {
  let funcName: string | null = null;
  if (operand.startsWith("$")) {
    funcName = operand;
  } else {
    const idx = parseInt(operand);
    if (isNaN(idx) || !lastWasmData) return null;
    const name = lastWasmData.functionNames.get(idx) ?? lastWasmData.exportNames.get(idx);
    if (name) funcName = "$" + name;
    else return `→ function #${idx}`;
  }
  if (!funcName) return null;
  const sig = findWatFuncSignature(watModel, funcName);
  if (sig) {
    const ret = sig.results.length ? " → " + sig.results.join(", ") : "";
    return `→ **${funcName}**(${sig.params.join(", ")})${ret}`;
  }
  return `→ **${funcName}**`;
}

/** Find enclosing function name for a WAT line (search upward for (func $name). */
function findEnclosingWatFunc(watModel: monaco.editor.ITextModel, lineNumber: number): string | null {
  for (let i = lineNumber; i >= 1; i--) {
    const text = watModel.getLineContent(i);
    const m = text.match(/\(func\s+(\$\S+)/);
    if (m) return m[1];
  }
  return null;
}

/** Cached map of TS declaration name → line range, built from the AST. */
interface TsSymbolInfo {
  startLine: number;
  endLine: number;
}
let tsSymbolCache: { model: monaco.editor.ITextModel; version: number; map: Map<string, TsSymbolInfo> } | null = null;

function getTsSymbolMap(tsModel: monaco.editor.ITextModel): Map<string, TsSymbolInfo> {
  const version = tsModel.getVersionId();
  if (tsSymbolCache?.model === tsModel && tsSymbolCache.version === version) return tsSymbolCache.map;

  const map = new Map<string, TsSymbolInfo>();
  if (tsModel.getLanguageId() === "python") return map;
  const text = tsModel.getValue();
  const sf = ts.createSourceFile("example.ts", text, ts.ScriptTarget.Latest, true);

  function add(name: string, node: ts.Node) {
    if (map.has(name)) return;
    const startLine = sf.getLineAndCharacterOfPosition(node.getStart()).line + 1;
    const endLine = sf.getLineAndCharacterOfPosition(node.getEnd()).line + 1;
    map.set(name, { startLine, endLine });
  }

  function visit(node: ts.Node, prefix: string) {
    if (ts.isFunctionDeclaration(node) && node.name) {
      add(prefix + node.name.text, node);
    } else if (ts.isClassDeclaration(node) && node.name) {
      const cls = node.name.text;
      add(prefix + cls, node);
      ts.forEachChild(node, (child) => visit(child, cls + "."));
      return;
    } else if (ts.isMethodDeclaration(node) && ts.isIdentifier(node.name)) {
      add(prefix + node.name.text, node);
    } else if (ts.isConstructorDeclaration(node)) {
      add(prefix + "constructor", node);
    } else if (ts.isGetAccessorDeclaration(node) && ts.isIdentifier(node.name)) {
      add(prefix + node.name.text, node);
      add(prefix + "get_" + node.name.text, node);
    } else if (ts.isSetAccessorDeclaration(node) && ts.isIdentifier(node.name)) {
      add(prefix + node.name.text, node);
      add(prefix + "set_" + node.name.text, node);
    } else if (ts.isPropertyDeclaration(node) && ts.isIdentifier(node.name)) {
      add(prefix + node.name.text, node);
    } else if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer &&
      (ts.isArrowFunction(node.initializer) || ts.isFunctionExpression(node.initializer))
    ) {
      add(prefix + node.name.text, node);
    }
    ts.forEachChild(node, (child) => visit(child, prefix));
  }

  ts.forEachChild(sf, (child) => visit(child, ""));
  tsSymbolCache = { model: tsModel, version, map };
  return map;
}

/** Find a TS source line for a WAT function name using the TS AST. */
function findTsSourceLine(tsModel: monaco.editor.ITextModel, funcName: string): number | null {
  const name = funcName.replace(/^\$/, "");
  const map = getTsSymbolMap(tsModel);
  const info = map.get(name) ?? (name.includes(".") ? map.get(name.split(".").pop()!) : undefined);
  return info?.startLine ?? null;
}

/** Find which TS function the cursor is inside, using AST line ranges. */
function findEnclosingTsFunc(tsModel: monaco.editor.ITextModel, lineNumber: number): string | null {
  const map = getTsSymbolMap(tsModel);
  let best: string | null = null;
  let bestSize = Infinity;
  for (const [name, { startLine, endLine }] of map) {
    if (lineNumber >= startLine && lineNumber <= endLine) {
      const size = endLine - startLine;
      if (size < bestSize) {
        bestSize = size;
        best = name;
      }
    }
  }
  return best;
}

monaco.languages.registerHoverProvider("wat", {
  provideHover(model, position) {
    const line = model.getLineContent(position.lineNumber);
    const parts: string[] = [];

    // Line-level explanation
    const lineDesc = describeWatLine(line);
    if (lineDesc) parts.push(lineDesc);

    // Resolve call/call_indirect targets
    const callM = line.trim().match(/^(call(?:_indirect)?)\s+(\$?\S+)/);
    if (callM) {
      const resolved = resolveCallTarget(model, callM[2]);
      if (resolved) parts.push(resolved);
    }

    // Resolve type references: "type N", "(type $name)", "call_indirect (type N)"
    const typeRefs = [...line.matchAll(/\(type\s+(\$?\S+)\s*\)/g), ...line.matchAll(/^[\s]*type\s+(\d+)/g)];
    for (const tm of typeRefs) {
      const sig = resolveWatType(model, tm[1]);
      if (sig) parts.push(`→ ${sig}`);
    }

    // Token-level explanation for the hovered word
    const token = getWatTokenAt(line, position.column);
    if (token && token.length > 0) {
      const doc = describeWatInstruction(token) || WAT_KEYWORD_DOCS[token];
      if (doc && (!lineDesc || !lineDesc.includes(doc.brief))) {
        const link = doc.url ? ` — [docs ↗](${doc.url})` : "";
        parts.push(`**${token}** — ${doc.brief}${link}`);
      } else if (doc?.url) {
        parts.push(`[${token} docs ↗](${doc.url})`);
      }
    }

    if (parts.length === 0) return null;

    const word = model.getWordAtPosition(position);
    const range = word
      ? new monaco.Range(position.lineNumber, word.startColumn, position.lineNumber, word.endColumn)
      : new monaco.Range(position.lineNumber, position.column, position.lineNumber, position.column + 1);

    return { range, contents: parts.map((value) => ({ value })) };
  },
});

// ─── Virtual file system ────────────────────────────────────────────────
interface FileEntry {
  path: string;
  displayName: string;
  language: string;
  model: monaco.editor.ITextModel;
  readOnly: boolean;
  folder: "input" | "output";
  compiled: boolean;
  binarySize?: number;
  binaryData?: Uint8Array;
  /** Of what `js2wasm` writes for the program by default. */
  optimizedGzipSize?: number;
}

function createFileEntry(
  path: string,
  language: string,
  readOnly: boolean,
  folder: "input" | "output",
  initialValue: string,
): FileEntry {
  const displayName = path.split("/").pop()!;
  const uri = monaco.Uri.parse(`file:///${path}`);
  const model = monaco.editor.createModel(initialValue, language, uri);
  return {
    path,
    displayName,
    language,
    model,
    readOnly,
    folder,
    compiled: folder === "input",
  };
}

const files: FileEntry[] = [
  createFileEntry("examples/dom/calendar.ts", "typescript", false, "input", DEFAULT_SOURCE),
  createFileEntry("output/example.wat", "wat", true, "output", ""),
  createFileEntry("output/example.wasm", "text", true, "output", ""),
  createFileEntry("output/example.js", "javascript", true, "output", ""),
];

const fileMap = new Map<string, FileEntry>(files.map((f) => [f.path, f]));
/** The file of the program that the editor shows. */
const inputFile = fileMap.get("examples/dom/calendar.ts")!;
const program = new EditorProgram((path) => showProgramFile(path));
program.open({ [inputFile.path]: DEFAULT_SOURCE }, inputFile.path);
const live = document.querySelector<HTMLInputElement>("#live-edits")!;
const tools = document.getElementById("program-tools")!;
const makeEntry = document.getElementById("make-entry")!;
tools.prepend(program.bar);
const edits = new LiveEdits();
const builder = new BuildWorker();
let inputModelChangeDisposable: monaco.IDisposable | undefined;
let runOnEdit = false;

function sourceChanged(): void {
  clearT262FailureAnnotations();
  program.showErrors([]);
  lastResult = null;
  runBtn.disabled = false;
  benchBtn.disabled = true;
  downloadWasmBtn.disabled = true;
  forgetOptimizedSize();
  scheduleAstRefreshFromEditor();
  timingSpan.textContent = live.checked ? "Edited…" : "";
  if (live.checked) edits.schedule(() => void (runOnEdit ? compileAndRun() : compileOnly()));
  else edits.cancel();
}

live.onchange = () => {
  if (live.checked) sourceChanged();
  else {
    edits.cancel();
    runBtn.disabled = false;
    timingSpan.textContent = "";
  }
};

bindNewFile(program, (path) => {
  program.open({ ...program.sources(), [path]: "" }, program.entry);
  showProgramFile(path);
  editorForTab("ts-source")?.focus();
  sourceChanged();
});

makeEntry.onclick = () => {
  openProgram(program.sources(), inputFile.path);
  void compileAndRun();
};

/** Put a program of one file into the editor. */
function setInputSourceModel(path: string, source: string): void {
  openProgram({ [path]: source }, path);
}

function openProgram(sources: Readonly<Record<string, string>>, entry: string, shown = entry): void {
  edits.cancel();
  endRun();
  runOnEdit = false;
  inputModelChangeDisposable?.dispose();
  program.open(sources, entry);
  showProgramFile(shown);
  syncOutputDisplayNames();
  queueSidebarRefresh();
}

/** Show another file of the program. What the program was compiled to stays. */
function showProgramFile(path: string): void {
  const model = program.model(path);
  if (inputFile.model !== model) monaco.editor.setModelMarkers(inputFile.model, T262_MARKER_OWNER, []);
  inputFile.path = path;
  inputFile.displayName = path.split("/").pop()!;
  inputFile.model = model;
  program.showChosen(path);
  (tabDefs["ts-source"] as EditorTabDef).model = model;
  makeEntry.hidden = path === program.entry || isNodeProgram(program.entry);
  inputModelChangeDisposable?.dispose();
  inputModelChangeDisposable = model.onDidChangeContent(sourceChanged);
  for (const slot of editorSlots) {
    if (!slot.panelId) continue;
    if (layout.getActiveTabForPanel(slot.panelId) !== "ts-source") continue;
    slot.editor.setModel(model);
  }
  updateTabLabel("ts-source", inputFile.displayName, undefined, tabTooltips["ts-source"]);
  t262SetActive(path);
  revealSourceTab();
  updateAstPanel();
}

/**
 * Put the example into the editor and answer true, or false if its program was there already: then only its file `shown`
 * comes to the front, and what the visitor wrote stays.
 */
async function openExample(example: Example, shown = example.entry): Promise<boolean> {
  if (program.entry === example.entry && shown !== inputFile.path) {
    showProgramFile(shown);
    return false;
  }
  const sources = await loadExample(example);
  t262ExpandedFolders.add(`__ex_${exampleName(example.entry).split("/")[0]}__`);
  openProgram(sources, example.entry, shown);
  return true;
}

function resolveLocalExampleImport(fromPath: string, specifier: string): string | null {
  if (!specifier.startsWith(".")) return null;
  const fromParts = fromPath.split("/");
  fromParts.pop();
  const specParts = specifier.split("/");
  for (const part of specParts) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (fromParts.length > 0) fromParts.pop();
      continue;
    }
    fromParts.push(part);
  }
  return fromParts.join("/");
}

function getImportSpecifierAtPosition(model: monaco.editor.ITextModel, position: monaco.Position): string | null {
  const line = model.getLineContent(position.lineNumber);
  const matches = [...line.matchAll(/["']([^"']+)["']/g)];
  for (const match of matches) {
    const full = match[0];
    const spec = match[1];
    const start = (match.index ?? 0) + 1;
    const end = start + full.length;
    if (position.column >= start && position.column <= end) {
      return spec;
    }
  }
  return null;
}

function openLocalImportedSource(specifier: string): void {
  const path = resolveLocalExampleImport(inputFile.path, specifier);
  if (path !== null && program.has(path)) showProgramFile(path);
}

// ─── Editor pool ─────────────────────────────────────────────────────────
const MOBILE_LAYOUT_QUERY = "(max-width: 900px), (max-height: 720px)";

const editorOpts: monaco.editor.IStandaloneEditorConstructionOptions = {
  theme: "cursor-dark",
  fontSize: 13,
  fontFamily: '"SF Mono", "Fira Code", monospace',
  minimap: { enabled: false },
  lineNumbers: window.matchMedia(MOBILE_LAYOUT_QUERY).matches ? "off" : "on",
  tabSize: 2,
  automaticLayout: true,
  scrollBeyondLastLine: false,
};

interface EditorSlot {
  editor: monaco.editor.IStandaloneCodeEditor;
  wrapper: HTMLDivElement;
  panelId: string | null;
}
const editorSlots: EditorSlot[] = [];
const editorViewStates = new Map<string, monaco.editor.ICodeEditorViewState | null>();

function createEditorSlot(): EditorSlot {
  const wrapper = document.createElement("div");
  wrapper.style.cssText = "width:100%;height:100%";
  const ed = monaco.editor.create(wrapper, editorOpts);
  const slot: EditorSlot = { editor: ed, wrapper, panelId: null };
  editorSlots.push(slot);
  setupEditorHandlers(ed);
  return slot;
}

const watFile = fileMap.get("output/example.wat")!;
const wasmHexFile = fileMap.get("output/example.wasm")!;
const modularFile = fileMap.get("output/example.js")!;

const slotLeft = createEditorSlot();
slotLeft.editor.setModel(inputFile.model);
slotLeft.editor.updateOptions({ readOnly: false });

const slotRight = createEditorSlot();
slotRight.editor.setModel(watFile.model);
slotRight.editor.updateOptions({ readOnly: true, glyphMargin: true });

syncOutputDisplayNames();

// Tab ID ↔ file path mapping
const tabToFile: Record<string, string> = {
  "ts-source": "examples/dom/calendar.ts",
  "wat-output": "output/example.wat",
  "wasm-hex": "output/example.wasm",
  "modular-ts": "output/example.js",
};
const fileToTab: Record<string, string> = {};
for (const [tab, file] of Object.entries(tabToFile)) fileToTab[file] = tab;

function sourceBaseName(): string {
  return program.entry.replace(/^.*\/|\.[^./]+$/g, "") || "example";
}

function syncOutputDisplayNames(): void {
  const base = sourceBaseName();
  watFile.displayName = `${base}.wat`;
  wasmHexFile.displayName = `${base}.wasm`;
  modularFile.displayName = `${base}.js`;
}

// Find the editor currently showing a given tab
function editorForTab(tabId: string): monaco.editor.IStandaloneCodeEditor | null {
  const panelId = layout.findPanelForTab(tabId);
  if (!panelId) return null;
  const slot = editorSlots.find((s) => s.panelId === panelId);
  // Check the panel's active tab matches
  if (slot && layout.getActiveTabForPanel(panelId) === tabId) return slot.editor;
  return null;
}

// Find the editor in a specific panel
function editorForPanel(panelId: string): EditorSlot | null {
  return editorSlots.find((s) => s.panelId === panelId) ?? null;
}

// ─── DOM references ─────────────────────────────────────────────────────
const timingSpan = document.getElementById("timing") as HTMLSpanElement;
const runBtn = document.getElementById("run") as HTMLButtonElement;
const downloadWasmBtn = document.getElementById("download-wasm") as HTMLButtonElement;
const benchBtn = document.getElementById("bench") as HTMLButtonElement;
const toolbarLogoEl = document.getElementById("sidebar-logo") as HTMLAnchorElement | null;
const panelTabControlsEl = document.getElementById("panel-tab-controls") as HTMLElement | null;
const panelSidebarToggleBtn = document.getElementById("panel-sidebar-toggle") as HTMLButtonElement | null;
const panelBottomToggleBtn = document.getElementById("panel-bottom-toggle") as HTMLButtonElement | null;
const rightEditorControlsSlotEl = document.createElement("div");
rightEditorControlsSlotEl.className = "panel-tab-controls-slot right-editor-controls-slot";
const rightEditorControlsEl = document.createElement("div");
rightEditorControlsEl.className = "panel-tab-controls right-editor-controls";
rightEditorControlsSlotEl.appendChild(rightEditorControlsEl);
const bottomPanelControlsSlotEl = document.createElement("div");
bottomPanelControlsSlotEl.className = "panel-tab-controls-slot bottom-panel-controls-slot";
const bottomPanelControlsEl = document.createElement("div");
bottomPanelControlsEl.className = "panel-tab-controls right-editor-controls";
bottomPanelControlsSlotEl.appendChild(bottomPanelControlsEl);
const mobileSidebarOverlayEl = document.getElementById("mobile-sidebar-overlay") as HTMLElement | null;
const mobileSidebarCloseBtn = document.getElementById("mobile-sidebar-close") as HTMLButtonElement | null;
const mobileSidebarContentEl = document.getElementById("mobile-sidebar-content") as HTMLElement | null;
const layoutRootEl = document.getElementById("layout-root") as HTMLElement;
let bottomPanelSplitEl: HTMLElement | null = null;

const mobileLayoutMedia = window.matchMedia(MOBILE_LAYOUT_QUERY);
let mobileSidebarOpen = false;
let mobileBottomCollapsed = false;

function syncResponsiveEditorOptions(): void {
  const mobile = mobileLayoutMedia.matches;
  for (const slot of editorSlots) {
    slot.editor.updateOptions({
      lineNumbers: mobile ? "off" : "on",
      lineNumbersMinChars: mobile ? 0 : 3,
    });
  }
}

function mountPanelTabControls(): void {
  if (!panelTabControlsEl) return;
  const controlsSlot = layoutRootEl.querySelector(".panel-tab-controls-slot") as HTMLElement | null;
  const sourceTabEl = layoutRootEl.querySelector('.panel-tab[data-tab="ts-source"]') as HTMLElement | null;
  const rightEditorTabBarEl = layoutRootEl.querySelector(
    '.layout-child[data-panel="editor-right"] .panel-tab-bar',
  ) as HTMLElement | null;
  if (mobileLayoutMedia.matches) {
    const mobileEditorTabBarEl = layoutRootEl.querySelector(
      '.layout-child[data-panel="editor-main"] .panel-tab-bar',
    ) as HTMLElement | null;
    const mobileOutputTabBarEl = layoutRootEl.querySelector(
      '.layout-child[data-panel="output-main"] .panel-tab-bar',
    ) as HTMLElement | null;
    if (controlsSlot && controlsSlot.firstElementChild !== panelTabControlsEl) {
      controlsSlot.appendChild(panelTabControlsEl);
    }
    if (controlsSlot) {
      controlsSlot.style.display = "";
    }
    if (runBtn.parentElement !== panelTabControlsEl) {
      panelTabControlsEl.appendChild(runBtn);
    }
    if (mobileEditorTabBarEl) {
      if (mobileEditorTabBarEl.lastElementChild !== rightEditorControlsSlotEl) {
        mobileEditorTabBarEl.appendChild(rightEditorControlsSlotEl);
      }
      if (panelSidebarToggleBtn && rightEditorControlsEl.firstElementChild !== panelSidebarToggleBtn) {
        rightEditorControlsEl.insertBefore(panelSidebarToggleBtn, rightEditorControlsEl.firstChild);
      }
      if (
        panelBottomToggleBtn &&
        mobileBottomCollapsed &&
        panelBottomToggleBtn.parentElement !== rightEditorControlsEl
      ) {
        rightEditorControlsEl.appendChild(panelBottomToggleBtn);
      }
    }
    if (mobileOutputTabBarEl && panelBottomToggleBtn && !mobileBottomCollapsed) {
      if (mobileOutputTabBarEl.firstElementChild !== bottomPanelControlsSlotEl) {
        mobileOutputTabBarEl.insertBefore(bottomPanelControlsSlotEl, mobileOutputTabBarEl.firstChild);
      }
      if (panelBottomToggleBtn.parentElement !== bottomPanelControlsEl) {
        bottomPanelControlsEl.appendChild(panelBottomToggleBtn);
      }
    } else if (bottomPanelControlsSlotEl.parentElement) {
      bottomPanelControlsSlotEl.parentElement.removeChild(bottomPanelControlsSlotEl);
    }
    if (sourceTabEl && timingSpan.parentElement === sourceTabEl) {
      sourceTabEl.removeChild(timingSpan);
    }
    return;
  }
  if (bottomPanelControlsSlotEl.parentElement) {
    bottomPanelControlsSlotEl.parentElement.removeChild(bottomPanelControlsSlotEl);
  }
  if (!controlsSlot) {
    if (panelTabControlsEl.parentElement) {
      panelTabControlsEl.parentElement.removeChild(panelTabControlsEl);
    }
    if (sourceTabEl && timingSpan.parentElement === sourceTabEl) {
      sourceTabEl.removeChild(timingSpan);
    }
    return;
  }
  if (controlsSlot.firstElementChild !== panelTabControlsEl) {
    controlsSlot.appendChild(panelTabControlsEl);
  }
  controlsSlot.style.display = "";
  if (runBtn.parentElement !== panelTabControlsEl) {
    panelTabControlsEl.appendChild(runBtn);
  }
  if (rightEditorTabBarEl) {
    if (rightEditorTabBarEl.lastElementChild !== rightEditorControlsSlotEl) {
      rightEditorTabBarEl.appendChild(rightEditorControlsSlotEl);
    }
    if (panelSidebarToggleBtn && rightEditorControlsEl.firstElementChild !== panelSidebarToggleBtn) {
      rightEditorControlsEl.insertBefore(panelSidebarToggleBtn, rightEditorControlsEl.firstChild);
    }
    if (panelBottomToggleBtn && panelBottomToggleBtn.parentElement !== rightEditorControlsEl) {
      rightEditorControlsEl.appendChild(panelBottomToggleBtn);
    }
  }
  if (sourceTabEl && timingSpan.parentElement !== sourceTabEl) {
    sourceTabEl.appendChild(timingSpan);
  }
}

function syncPrimaryActionsPlacement(): void {
  if (!toolbarLogoEl || !panelTabControlsEl) return;
  if (mobileLayoutMedia.matches) {
    if (toolbarLogoEl.parentElement !== panelTabControlsEl) {
      panelTabControlsEl.insertBefore(toolbarLogoEl, panelTabControlsEl.firstChild);
    }
    return;
  }
  const sidebarVisible = mobileLayoutMedia.matches ? mobileSidebarOpen : layout.hasPanel("sidebar-left");
  if (sidebarVisible) {
    if (toolbarLogoEl.parentElement !== test262SidebarBrandEl) {
      test262SidebarBrandEl.insertBefore(toolbarLogoEl, test262SidebarBrandEl.firstChild);
    }
    return;
  }
  if (toolbarLogoEl.parentElement !== panelTabControlsEl) {
    panelTabControlsEl.insertBefore(toolbarLogoEl, panelTabControlsEl.firstChild);
  }
}

function syncMobileSidebar(): void {
  if (!mobileSidebarOverlayEl || !mobileSidebarContentEl) return;
  mobileSidebarOverlayEl.classList.toggle("open", mobileSidebarOpen);
  panelSidebarToggleBtn?.classList.toggle("active", mobileSidebarOpen);
  panelSidebarToggleBtn?.setAttribute("aria-pressed", mobileSidebarOpen ? "true" : "false");
  if (mobileSidebarOpen) {
    if (!mobileSidebarContentEl.contains(test262Panel)) {
      mobileSidebarContentEl.appendChild(test262Panel);
    }
    loadTest262();
  }
}

function closeMobileSidebar(): void {
  if (!mobileSidebarOpen) return;
  mobileSidebarOpen = false;
  syncMobileSidebar();
}

function toggleMobileSidebar(): void {
  mobileSidebarOpen = !mobileSidebarOpen;
  syncMobileSidebar();
}

function closeMobileSidebarAfterSelection(): void {
  if (!mobileLayoutMedia.matches) return;
  closeMobileSidebar();
  syncSidebarToggleButton();
}

function getBottomPanelSplitEl(): HTMLElement | null {
  const rootSplitEl = layoutRootEl.querySelector(":scope > .layout-split") as HTMLElement | null;
  if (!rootSplitEl) return null;
  if (rootSplitEl.style.flexDirection === "column") {
    return rootSplitEl;
  }
  const mainColumnHostEl = rootSplitEl.querySelector(":scope > .layout-child:last-child") as HTMLElement | null;
  if (!mainColumnHostEl) return null;
  return mainColumnHostEl.querySelector('.layout-child[data-panel="output-left"]') ? mainColumnHostEl : null;
}

function syncMobileBottomPanel(): void {
  const nextSplitEl = getBottomPanelSplitEl();
  if (bottomPanelSplitEl && bottomPanelSplitEl !== nextSplitEl) {
    bottomPanelSplitEl.classList.remove("bottom-collapsible", "bottom-collapsed");
  }
  bottomPanelSplitEl = nextSplitEl;
  bottomPanelSplitEl?.classList.add("bottom-collapsible");
  bottomPanelSplitEl?.classList.toggle("bottom-collapsed", mobileBottomCollapsed);
  panelBottomToggleBtn?.classList.toggle("active", !mobileBottomCollapsed);
  panelBottomToggleBtn?.setAttribute("aria-pressed", (!mobileBottomCollapsed).toString());
}

function toggleMobileBottomPanel(): void {
  mobileBottomCollapsed = !mobileBottomCollapsed;
  syncMobileBottomPanel();
  layout.onLayoutChanged?.();
}

inputModelChangeDisposable = inputFile.model.onDidChangeContent(sourceChanged);

// Create output panel elements programmatically (mounted by layout system)
const consolePre = document.createElement("pre");
consolePre.id = "console-panel";
consolePre.className = "console";

const errorsPre = document.createElement("pre");
errorsPre.id = "errors-panel";
errorsPre.className = "error";

const previewPanel = document.createElement("div");
previewPanel.id = "preview-panel";

/** It imports the Python files in the editor as they are when a command starts. */
const pythonPrompt = new PythonPrompt(() => ({ files: program.sources(), entry: program.entry }));

const treemapPanel = document.createElement("div");
treemapPanel.id = "treemap-panel";

// ─── Test262 browser panel ──────────────────────────────────────────────────
const test262Panel = document.createElement("div");
test262Panel.id = "test262-panel";
test262Panel.innerHTML = `
  <div class="t262-browser">
    <div class="t262-sidebar-topbar">
      <div class="t262-sidebar-brand">
        <div class="t262-sidebar-title">Playground</div>
      </div>
      <div class="t262-sidebar-topbar-actions"></div>
    </div>
    <div class="t262-list">
      <div class="example-list"></div>
      <div class="suite-list"></div>
    </div>
    <div class="t262-search-wrap">
      <input class="t262-search" type="text" placeholder="File filter" />
    </div>
  </div>
`;
const test262SidebarTopbarActionsEl = test262Panel.querySelector(".t262-sidebar-topbar-actions") as HTMLElement;
const test262SidebarBrandEl = test262Panel.querySelector(".t262-sidebar-brand") as HTMLElement;

interface T262Category {
  name: string;
  path: string;
  fileCount: number;
  files: string[];
}
interface T262CategorySummary {
  name: string;
  path: string;
  fileCount: number;
}
let t262Index: T262CategorySummary[] | null = null;
const t262FilesCache = new Map<string, string[]>();
let staticT262Files: Record<string, string[]> | null = null;
let staticT262FileResults: Record<string, T262FileResult[]> | null = null;
let staticEquivTests: { name: string; source: string }[] | null = null;
let bundledEquivTests: { name: string; source: string }[] | null = null;
const prefersStaticPlaygroundData =
  location.protocol === "https:" || (location.hostname !== "localhost" && location.hostname !== "127.0.0.1");
const TEST262_REMOTE_BASE = "https://raw.githubusercontent.com/tc39/test262/main/";

async function fetchJson<T>(path: string): Promise<T | null> {
  try {
    const resp = await fetch(path);
    if (!resp.ok) return null;
    return (await resp.json()) as T;
  } catch {
    return null;
  }
}

async function fetchText(path: string): Promise<string | null> {
  try {
    const resp = await fetch(path);
    if (!resp.ok) return null;
    return await resp.text();
  } catch {
    return null;
  }
}

async function fetchJsonFromPaths<T>(paths: string[]): Promise<T | null> {
  for (const path of paths) {
    const data = await fetchJson<T>(path);
    if (data != null) return data;
  }
  return null;
}

function staticPlaygroundJsonPaths(fileName: string): string[] {
  return prefersStaticPlaygroundData
    ? [resolveSiteLink(`playground-data/${fileName}`)]
    : [`/playground-data/${fileName}`, `/playground/playground-data/${fileName}`, `playground-data/${fileName}`];
}

async function loadStaticEquivTests(): Promise<{ name: string; source: string }[]> {
  if (staticEquivTests) return staticEquivTests;
  staticEquivTests =
    (await fetchJsonFromPaths<{ name: string; source: string }[]>(staticPlaygroundJsonPaths("equiv-tests.json"))) ?? [];
  return staticEquivTests;
}

function parseEquivTestsFromContent(content: string): { name: string; source: string }[] {
  const tests: { name: string; source: string }[] = [];
  const itRegex = /it\((["'])(.*?)\1[\s\S]*?(?:compileToWasm|assertEquivalent)\(\s*`([\s\S]*?)`/g;
  let match: RegExpExecArray | null;
  while ((match = itRegex.exec(content)) !== null) {
    const name = match[2];
    let source = match[3];
    const lines = source.split("\n");
    const nonEmpty = lines.filter((l) => l.trim().length > 0);
    if (nonEmpty.length > 0) {
      const minIndent = Math.min(...nonEmpty.map((l) => l.match(/^(\s*)/)?.[1].length ?? 0));
      source = lines
        .map((l) => l.slice(minIndent))
        .join("\n")
        .trim();
    }
    tests.push({ name, source });
  }
  return tests;
}

async function loadBundledEquivTests(): Promise<{ name: string; source: string }[]> {
  if (bundledEquivTests) return bundledEquivTests;
  const tests: { name: string; source: string }[] = [];
  for (const key of Object.keys(rawEquivTestModules).sort()) {
    const loader = rawEquivTestModules[key] as (() => Promise<string>) | undefined;
    if (!loader) continue;
    const content = await loader();
    tests.push(...parseEquivTestsFromContent(content));
  }
  bundledEquivTests = tests;
  return bundledEquivTests;
}

async function loadStaticT262Files(): Promise<Record<string, string[]>> {
  if (staticT262Files) return staticT262Files;
  staticT262Files =
    (await fetchJsonFromPaths<Record<string, string[]>>(staticPlaygroundJsonPaths("test262-files.json"))) ?? {};
  return staticT262Files;
}

async function loadStaticT262FileResults(): Promise<Record<string, T262FileResult[]>> {
  if (staticT262FileResults) return staticT262FileResults;
  staticT262FileResults =
    (await fetchJsonFromPaths<Record<string, T262FileResult[]>>(
      staticPlaygroundJsonPaths("test262-file-results.json"),
    )) ?? {};
  return staticT262FileResults;
}

// ── Test262 results data ──
interface T262Report {
  summary: { total: number; pass: number; fail: number; skip: number; compile_error: number };
  categories: { name: string; pass: number; fail: number; skip: number; compile_error: number }[];
}
interface T262FileResult {
  file: string;
  status: string;
  error?: string;
  passed?: number;
  total?: number;
  tests?: { name?: string; status?: string }[];
  sourceUrl?: string;
}
interface NpmCompatTestFile {
  path: string;
  status: string;
  error?: string;
  passed?: number;
  total?: number;
  source?: string;
  sourceUrl?: string;
  tests?: { name?: string; status?: string }[];
}
interface NpmCompatPlayground {
  kind: string;
  label: string;
  files: NpmCompatTestFile[];
  summary: SuiteSummary;
  note?: string;
}
interface NpmCompatPackage {
  name: string;
  version?: string;
  tests?: { reason?: string; status?: string; passed?: number | null; total?: number | null } | null;
  playground?: NpmCompatPlayground;
}
interface T262FailureAnnotation {
  status: string;
  message: string;
  sourceLine: number;
  sourceColumn: number;
  watLine: number | null;
  wasmLine: number | null;
}
type SuiteSummary = T262Report["summary"];
interface T262TrendRun {
  timestamp: string;
  pass: number;
  fail: number;
  ce: number;
  skip: number;
  total: number;
}

let t262Report: T262Report | null = null;
const t262FileResultsCache = new Map<string, T262FileResult[]>();
let npmCompatPackages: NpmCompatPackage[] | null = null;

async function loadLatestT262Summary(): Promise<T262Report["summary"] | null> {
  const runs = await fetchJson<T262TrendRun[]>(resolveSiteLink("benchmarks/results/runs/index.json"));
  const latest = runs?.[runs.length - 1];
  if (!latest || latest.total === 0) return null;
  return {
    total: latest.total,
    pass: latest.pass,
    fail: latest.fail,
    skip: latest.skip,
    compile_error: latest.ce,
  };
}

async function t262LoadReport(): Promise<T262Report | null> {
  if (t262Report) return t262Report;
  const latestSummary = prefersStaticPlaygroundData ? await loadLatestT262Summary() : null;
  const data = prefersStaticPlaygroundData
    ? await fetchJson<T262Report>(resolveSiteLink("benchmarks/results/test262-report.json"))
    : ((await fetchJson<T262Report | { error: string }>("/api/test262-results")) ??
      (await fetchJson<T262Report>(resolveSiteLink("benchmarks/results/test262-report.json"))));
  if ((!data || "error" in data) && !latestSummary) return null;
  const report =
    !data || "error" in data
      ? { summary: latestSummary!, categories: [] }
      : {
          ...(data as T262Report),
          summary: latestSummary ?? (data as T262Report).summary,
        };
  if (!report.summary || report.summary.total === 0) return null;
  t262Report = report;
  return t262Report;
}

async function t262LoadFileResults(category: string): Promise<T262FileResult[]> {
  if (t262FileResultsCache.has(category)) return t262FileResultsCache.get(category)!;
  let data: T262FileResult[] | null = null;
  if (!prefersStaticPlaygroundData) {
    data = await fetchJson<T262FileResult[]>(`/api/test262-file-results?category=${encodeURIComponent(category)}`);
  }
  if (!data) {
    const staticResults = await loadStaticT262FileResults();
    data = staticResults[category] ?? null;
  }
  const resolved = data ?? [];
  t262FileResultsCache.set(category, resolved);
  return resolved;
}

async function loadNpmCompatPackages(): Promise<NpmCompatPackage[]> {
  if (npmCompatPackages) return npmCompatPackages;
  const data = await fetchJson<{ packages?: NpmCompatPackage[] }>(
    resolveSiteLink("benchmarks/results/npm-compat.json"),
  );
  npmCompatPackages = Array.isArray(data?.packages) ? data.packages : [];
  return npmCompatPackages;
}

function t262GetCategoryStats(
  catName: string,
): { pass: number; fail: number; skip: number; compile_error: number } | null {
  if (!t262Report) return null;
  return t262Report.categories.find((c) => c.name === catName) ?? null;
}

function normalizeT262FilePath(file: string): string {
  return file.startsWith("test/") ? file.slice(5) : file;
}

function normalizeT262ResultPath(file: string): string {
  return normalizeT262FilePath(file);
}

function t262StatusIcon(status: string): string {
  switch (status) {
    case "pass":
      return '<span class="t262-file-status t262-status-pass">&#10003;</span>';
    case "fail":
      return '<span class="t262-file-status t262-status-fail">&#10007;</span>';
    case "compile_error":
      return '<span class="t262-file-status t262-status-ce">&#9888;</span>';
    case "skip":
      return '<span class="t262-file-status t262-status-skip">&#9675;</span>';
    default:
      return '<span class="t262-file-status" style="color:#555">?</span>';
  }
}

function t262PassRateColor(pct: number): string {
  if (pct >= 90) return "#4caf50";
  if (pct >= 50) return "#ff9800";
  return "#f44336";
}

function buildSuiteSummaryHtml(summary: SuiteSummary): string {
  const total = summary.total;
  const passP = total > 0 ? (summary.pass / total) * 100 : 0;
  const failP = total > 0 ? (summary.fail / total) * 100 : 0;
  const ceP = total > 0 ? (summary.compile_error / total) * 100 : 0;
  const skipP = total > 0 ? (summary.skip / total) * 100 : 0;
  return `
    <div class="t262-suite-summary">
      <div class="t262-stats-segments">
        <div class="t262-seg-pass" style="width:${passP}%"></div>
        <div class="t262-seg-fail" style="width:${failP}%"></div>
        <div class="t262-seg-ce" style="width:${ceP}%"></div>
        <div class="t262-seg-skip" style="width:${skipP}%"></div>
      </div>
      <div class="t262-stats-text">
        <strong>${summary.pass.toLocaleString()}</strong> pass /
        <strong>${total.toLocaleString()}</strong> total
        (${passP.toFixed(1)}%)
        &mdash;
        ${summary.fail.toLocaleString()} fail, ${summary.compile_error.toLocaleString()} CE, ${summary.skip.toLocaleString()} skip
      </div>
    </div>
  `;
}

function buildT262SummaryHtml(summary: T262Report["summary"]): string {
  return buildSuiteSummaryHtml(summary);
}

function buildEquivSummaryHtml(total: number): string {
  return buildSuiteSummaryHtml({
    total,
    pass: total,
    fail: 0,
    compile_error: 0,
    skip: 0,
  });
}
const t262ExpandedCats = new Set<string>();
let t262Filter = "";
let t262Debounce: ReturnType<typeof setTimeout> | null = null;
let t262ActivePath = inputFile.path;
let activeT262FileResult: T262FileResult | null = null;
let pendingT262SourceDecorations: monaco.editor.IModelDeltaDecoration[] = [];
let pendingT262WatDecorations: monaco.editor.IModelDeltaDecoration[] = [];
let pendingT262WasmDecorations: monaco.editor.IModelDeltaDecoration[] = [];
const t262EditorDecorations = new WeakMap<
  monaco.editor.IStandaloneCodeEditor,
  monaco.editor.IEditorDecorationsCollection
>();
const T262_MARKER_OWNER = "test262-selected-result";

async function t262LoadIndex(): Promise<T262CategorySummary[]> {
  if (t262Index) return t262Index;
  const loadStaticIndex = async (): Promise<{ categories: T262CategorySummary[] } | null> => {
    const staticIndex = await fetchJsonFromPaths<{ categories: T262CategorySummary[] } | T262CategorySummary[]>(
      staticPlaygroundJsonPaths("test262-index-summary.json"),
    );
    if (Array.isArray(staticIndex)) {
      return { categories: staticIndex };
    }
    if (staticIndex && Array.isArray(staticIndex.categories)) {
      return { categories: staticIndex.categories };
    }
    return null;
  };
  const loadApiIndex = async (): Promise<{ categories: T262CategorySummary[] } | null> => {
    return await fetchJson<{ categories: T262CategorySummary[] }>("/api/test262-index-summary");
  };
  const primary = prefersStaticPlaygroundData ? await loadStaticIndex() : await loadApiIndex();
  const fallback = primary || prefersStaticPlaygroundData ? null : await loadStaticIndex();
  const resolved =
    [primary, fallback].find((entry) => (entry?.categories?.length ?? 0) > 0) ?? primary ?? fallback ?? null;
  t262Index = resolved?.categories ?? [];
  return t262Index;
}

async function t262LoadFiles(category: string): Promise<string[]> {
  if (t262FilesCache.has(category)) return t262FilesCache.get(category)!;
  let files: string[] | null = null;
  if (!prefersStaticPlaygroundData) {
    files = await fetchJson<string[]>(`/api/test262-files?category=${encodeURIComponent(category)}`);
  }
  if (!files || files.length === 0) {
    files = (await loadStaticT262Files())[category] ?? null;
  }
  const resolved = [...new Set((files ?? []).map((file) => normalizeT262FilePath(file)))];
  t262FilesCache.set(category, resolved);
  return resolved;
}

async function t262LoadFile(path: string): Promise<string> {
  if (!prefersStaticPlaygroundData) {
    const apiData = await fetchText(`/api/test262-file?path=${encodeURIComponent(path)}`);
    if (apiData !== null) return apiData;
  }
  const normalizedPath = path.startsWith("test/") ? path : `test/${path}`;
  const staticPaths = prefersStaticPlaygroundData
    ? [resolveSiteLink(`test262/${normalizedPath}`)]
    : [`/test262/${normalizedPath}`, `/playground/test262/${normalizedPath}`, `test262/${normalizedPath}`];
  for (const staticPath of staticPaths) {
    const staticData = await fetchText(staticPath);
    if (staticData !== null) return staticData;
  }
  const remoteData = await fetchText(`${TEST262_REMOTE_BASE}${normalizedPath}`);
  if (remoteData !== null) return remoteData;
  return "";
}

interface EquivTest {
  name: string;
  index: number;
}
let equivIndex: EquivTest[] | null = null;

async function loadEquivIndex(): Promise<EquivTest[]> {
  if (equivIndex) return equivIndex;
  let data: EquivTest[] | null = null;
  if (!prefersStaticPlaygroundData) {
    data = await fetchJson<EquivTest[]>("/api/equiv-index");
  }
  if ((!data || data.length === 0) && prefersStaticPlaygroundData) {
    const staticTests = await loadStaticEquivTests();
    if (staticTests.length > 0) {
      data = staticTests.map((t, index) => ({ name: t.name, index }));
    }
  }
  if (!data || data.length === 0) {
    const bundledTests = await loadBundledEquivTests();
    if (bundledTests.length > 0) {
      data = bundledTests.map((t, index) => ({ name: t.name, index }));
    }
  }
  if (data && data.length > 0) {
    equivIndex = data;
    return equivIndex;
  }
  return [];
}

async function loadEquivSource(idx: number): Promise<string> {
  if (!prefersStaticPlaygroundData) {
    const apiData = await fetchText(`/api/equiv-source?index=${idx}`);
    if (apiData !== null) return apiData;
  }
  const localTests = prefersStaticPlaygroundData ? await loadStaticEquivTests() : await loadBundledEquivTests();
  let source = localTests[idx]?.source;
  if (source != null) return source;
  if (prefersStaticPlaygroundData) {
    source = (await loadBundledEquivTests())[idx]?.source;
    if (source != null) return source;
  }
  return "";
}

function t262FileName(fullPath: string): string {
  const parts = fullPath.split("/");
  return parts[parts.length - 1];
}

function t262SetActive(filePath: string) {
  t262ActivePath = filePath;
  // Update active class on all file elements
  const allFiles = test262Panel.querySelectorAll(".t262-file");
  allFiles.forEach((el) => {
    const htmlEl = el as HTMLElement;
    htmlEl.classList.toggle("active", htmlEl.dataset.path === filePath);
  });
}

function clearT262FailureAnnotations() {
  activeT262FileResult = null;
  pendingT262SourceDecorations = [];
  pendingT262WatDecorations = [];
  pendingT262WasmDecorations = [];
  monaco.editor.setModelMarkers(inputFile.model, T262_MARKER_OWNER, []);
  monaco.editor.setModelMarkers(watFile.model, T262_MARKER_OWNER, []);
  monaco.editor.setModelMarkers(wasmHexFile.model, T262_MARKER_OWNER, []);
  for (const slot of editorSlots) {
    if (!slot.panelId) continue;
    const existing = t262EditorDecorations.get(slot.editor);
    if (existing) existing.clear();
    t262EditorDecorations.delete(slot.editor);
  }
}

function t262ParseErrorLocation(error?: string): { line: number; column: number } | null {
  if (!error) return null;
  const match = error.match(/\bL(\d+)(?::(\d+))?\b/);
  if (!match) return null;
  return {
    line: Number(match[1]) || 1,
    column: Number(match[2]) || 1,
  };
}

function t262DecorationStyles(status: string): {
  lineClass: string;
  textClass: string;
  severity: monaco.MarkerSeverity;
} {
  switch (status) {
    case "fail":
      return { lineClass: "t262-line-fail", textClass: "t262-inline-fail", severity: monaco.MarkerSeverity.Error };
    case "compile_error":
      return { lineClass: "t262-line-ce", textClass: "t262-inline-ce", severity: monaco.MarkerSeverity.Warning };
    case "skip":
      return { lineClass: "t262-line-skip", textClass: "t262-inline-skip", severity: monaco.MarkerSeverity.Hint };
    default:
      return { lineClass: "", textClass: "t262-inline-fail", severity: monaco.MarkerSeverity.Info };
  }
}

function t262BuildLineDecoration(
  model: monaco.editor.ITextModel,
  lineNumber: number,
  message: string,
  status: string,
): monaco.editor.IModelDeltaDecoration {
  const clampedLine = Math.min(Math.max(lineNumber, 1), model.getLineCount());
  const styles = t262DecorationStyles(status);
  const maxColumn = model.getLineMaxColumn(clampedLine);
  return {
    range: new monaco.Range(clampedLine, maxColumn, clampedLine, maxColumn),
    options: {
      isWholeLine: true,
      className: styles.lineClass,
      hoverMessage: { value: message },
      after: {
        content: `  ${message}`,
        inlineClassName: styles.textClass,
      },
    },
  };
}

function t262SetModelLineMarker(
  model: monaco.editor.ITextModel,
  lineNumber: number,
  message: string,
  status: string,
  column = 1,
) {
  const styles = t262DecorationStyles(status);
  const clampedLine = Math.min(Math.max(lineNumber, 1), model.getLineCount());
  const clampedColumn = Math.min(Math.max(column, 1), model.getLineMaxColumn(clampedLine));
  monaco.editor.setModelMarkers(model, T262_MARKER_OWNER, [
    {
      severity: styles.severity,
      message,
      startLineNumber: clampedLine,
      startColumn: clampedColumn,
      endLineNumber: clampedLine,
      endColumn: model.getLineMaxColumn(clampedLine),
    },
  ]);
}

function applyT262DecorationsToVisibleEditors() {
  for (const slot of editorSlots) {
    if (!slot.panelId) continue;
    const existing = t262EditorDecorations.get(slot.editor);
    if (existing) existing.clear();

    const model = slot.editor.getModel();
    const pending =
      model === inputFile.model
        ? pendingT262SourceDecorations
        : model === watFile.model
          ? pendingT262WatDecorations
          : model === wasmHexModel
            ? pendingT262WasmDecorations
            : [];

    if (pending.length > 0) {
      t262EditorDecorations.set(slot.editor, slot.editor.createDecorationsCollection(pending));
    } else {
      t262EditorDecorations.delete(slot.editor);
    }
  }
}

function buildT262FailureAnnotation(result: T262FileResult): T262FailureAnnotation | null {
  if (result.status === "pass") return null;
  const location = t262ParseErrorLocation(result.error);
  const sourceLine = Math.min(Math.max(location?.line ?? 1, 1), inputFile.model.getLineCount());
  const sourceColumn = location?.column ?? 1;
  const target = lastResult?.success ? resolveTsTarget(sourceLine) : null;
  const watRange = target ? watLineForNode(target.name, target.treemapPath) : null;
  const wasmRange = target ? hexRangeForNode(target.name, target.treemapPath) : null;
  return {
    status: result.status,
    message: result.error ?? result.status,
    sourceLine,
    sourceColumn,
    watLine: watRange?.start ?? (lastResult?.success && watFile.model.getLineCount() > 0 ? 1 : null),
    wasmLine: wasmRange?.startLineNumber ?? (lastResult?.success && wasmHexFile.model.getLineCount() > 0 ? 1 : null),
  };
}

function syncT262FailureAnnotations() {
  pendingT262SourceDecorations = [];
  pendingT262WatDecorations = [];
  pendingT262WasmDecorations = [];
  monaco.editor.setModelMarkers(inputFile.model, T262_MARKER_OWNER, []);
  monaco.editor.setModelMarkers(watFile.model, T262_MARKER_OWNER, []);
  monaco.editor.setModelMarkers(wasmHexFile.model, T262_MARKER_OWNER, []);

  if (!activeT262FileResult || activeT262FileResult.status === "pass") {
    applyT262DecorationsToVisibleEditors();
    return;
  }

  const annotation = buildT262FailureAnnotation(activeT262FileResult);
  if (!annotation) {
    applyT262DecorationsToVisibleEditors();
    return;
  }

  pendingT262SourceDecorations = [
    t262BuildLineDecoration(inputFile.model, annotation.sourceLine, annotation.message, annotation.status),
  ];
  t262SetModelLineMarker(
    inputFile.model,
    annotation.sourceLine,
    annotation.message,
    annotation.status,
    annotation.sourceColumn,
  );

  if (annotation.watLine != null && watFile.model.getLineCount() > 0 && watFile.model.getValueLength() > 0) {
    pendingT262WatDecorations = [
      t262BuildLineDecoration(watFile.model, annotation.watLine, annotation.message, annotation.status),
    ];
    t262SetModelLineMarker(watFile.model, annotation.watLine, annotation.message, annotation.status);
  }

  if (annotation.wasmLine != null && wasmHexFile.model.getLineCount() > 0 && wasmHexFile.model.getValueLength() > 0) {
    pendingT262WasmDecorations = [
      t262BuildLineDecoration(wasmHexFile.model, annotation.wasmLine, annotation.message, annotation.status),
    ];
    t262SetModelLineMarker(wasmHexFile.model, annotation.wasmLine, annotation.message, annotation.status);
  }

  applyT262DecorationsToVisibleEditors();
}

async function t262LoadAndShow(filePath: string, fileResult: T262FileResult | null = null) {
  const content = await t262LoadFile(filePath);
  setInputSourceModel(filePath, content);
  revealSourceTab();
  t262SetActive(filePath);
  activeT262FileResult = fileResult;
  const fname = t262FileName(filePath);
  updateTabLabel("ts-source", fname, undefined, tabTooltips["ts-source"]);
  await compileOnly();
  closeMobileSidebarAfterSelection();
}

const npmCompatRequestedPackage = new URLSearchParams(location.search).get("npm");
let npmCompatDeepLinkApplied = false;

function npmCompatFolderKey(packageName: string): string {
  return `__npm_${packageName}__`;
}

function npmCompatFileKey(packageName: string, filePath: string): string {
  return `npm:${packageName}:${filePath}`;
}

function npmCompatStatusClass(status: string): string {
  switch (status) {
    case "pass":
      return " t262-file-pass";
    case "fail":
      return " t262-file-fail";
    case "compile_error":
      return " t262-file-ce";
    case "skip":
      return " t262-file-skip";
    default:
      return "";
  }
}

function npmCompatFallbackPlayground(pkg: NpmCompatPackage): NpmCompatPlayground {
  if (pkg.playground) return pkg.playground;
  const passed = Number(pkg.tests?.passed ?? 0);
  const total = Number(pkg.tests?.total ?? 0);
  return {
    kind: "unavailable",
    label: "package tests",
    files: [],
    summary: { pass: passed, fail: Math.max(0, total - passed), compile_error: 0, skip: 0, total },
    note:
      pkg.tests?.reason ??
      (total > 0
        ? "This report contains package-level results only; refresh the npm compatibility report for file-level tests."
        : "No file-level test metadata is included in this report snapshot."),
  };
}

async function npmLoadAndShow(packageName: string, file: NpmCompatTestFile): Promise<void> {
  let source = file.source ?? null;
  if (source === null && file.sourceUrl) source = await fetchText(file.sourceUrl);
  if (source === null) {
    showT262DeepLinkBanner(`Could not load npm test source: ${file.path}`, "warn");
    source = `// Source unavailable for ${file.path}\n// ${file.sourceUrl ?? "No source URL was recorded."}\n`;
  }

  const activePath = npmCompatFileKey(packageName, file.path);
  const packagePath = packageName.replace(/[^a-zA-Z0-9._-]/g, "_");
  const virtualPath = `input/npm/${packagePath}/${file.path.replace(/^\/+/, "")}`;
  clearT262FailureAnnotations();
  setInputSourceModel(virtualPath, source);
  revealSourceTab();
  t262SetActive(activePath);
  activeT262FileResult = {
    file: virtualPath,
    status: file.status,
    ...(file.error ? { error: file.error } : {}),
    ...(file.passed != null ? { passed: file.passed } : {}),
    ...(file.total != null ? { total: file.total } : {}),
    ...(file.tests ? { tests: file.tests } : {}),
  };
  updateTabLabel("ts-source", t262FileName(file.path), undefined, `${file.path} (${file.status})`);
  await compileOnly();

  if (file.status === "pass") {
    const count = file.total != null ? ` — ${file.passed ?? 0}/${file.total} tests passed` : " — passed";
    showT262DeepLinkBanner(`${packageName}/${file.path}${count}`, "pass");
  } else if (file.error) {
    showT262DeepLinkBanner(`${packageName}/${file.path}: ${file.error}`, file.status === "skip" ? "warn" : "fail");
  }
  closeMobileSidebarAfterSelection();
}

// Build a recursive tree from category paths
interface T262TreeNode {
  name: string; // segment name (e.g. "Math")
  fullPath: string; // full path up to this node (e.g. "built-ins/Math")
  children: Map<string, T262TreeNode>;
  categories: T262CategorySummary[]; // leaf categories at this node
}

interface BenchmarkExample {
  name: string;
  path: string;
  title: string;
  description: string;
  benchmarkFunction: string;
}

interface BenchmarkSidebarResult {
  wasmUs: number;
  jsUs: number;
  deltaPct: number;
}

interface BenchmarkSidebarSnapshot {
  path: string;
  wasmUs: number;
  jsUs: number;
}

const BENCHMARK_IDB_NAME = "js2wasm-benchmarks";
const BENCHMARK_IDB_STORE = "sidebar-results";

const benchmarkExamples: BenchmarkExample[] = [
  {
    name: "fib.ts",
    path: "examples/benchmarks/fib.ts",
    title: "fib(30)",
    description: "Recursive — pure i32/f64 math, no host calls",
    benchmarkFunction: "bench_fib",
  },
  {
    name: "loop.ts",
    path: "examples/benchmarks/loop.ts",
    title: "Loop: 1M Int32 sum",
    description: "Tight i32 loop with explicit | 0 wrap, no allocations",
    benchmarkFunction: "bench_loop",
  },
  {
    name: "dom.ts",
    path: "examples/benchmarks/dom.ts",
    title: "DOM: 100 elements",
    description: "Host boundary — createElement + appendChild",
    benchmarkFunction: "bench_dom",
  },
  {
    name: "string.ts",
    path: "examples/benchmarks/string.ts",
    title: "String: concat 1k",
    description: "wasm:js-string concat per iteration",
    benchmarkFunction: "bench_string",
  },
  {
    name: "array.ts",
    path: "examples/benchmarks/array.ts",
    title: "Array: fill+sum 10k",
    description: "Wasm GC array — push / get loop",
    benchmarkFunction: "bench_array",
  },
  {
    name: "style.ts",
    path: "examples/benchmarks/style.ts",
    title: "Style: 100 updates",
    description: "Host boundary — style.background per iteration",
    benchmarkFunction: "bench_style",
  },
];
const benchmarkSidebarResults = new Map<string, BenchmarkSidebarResult>();
let benchmarkSidebarSnapshotLoaded = false;

function isBrowserOnlyBenchmark(path: string): boolean {
  return path === "examples/benchmarks/dom.ts" || path === "examples/benchmarks/style.ts";
}

function openBenchmarkDb(): Promise<IDBDatabase | null> {
  return new Promise((resolve) => {
    if (typeof indexedDB === "undefined") {
      resolve(null);
      return;
    }
    const req = indexedDB.open(BENCHMARK_IDB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(BENCHMARK_IDB_STORE)) {
        db.createObjectStore(BENCHMARK_IDB_STORE);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => resolve(null);
  });
}

async function loadBrowserBenchmarkSidebarResults(): Promise<BenchmarkSidebarSnapshot[]> {
  const db = await openBenchmarkDb();
  if (!db) return [];
  return new Promise((resolve) => {
    const tx = db.transaction(BENCHMARK_IDB_STORE, "readonly");
    const store = tx.objectStore(BENCHMARK_IDB_STORE);
    const req = store.getAll();
    req.onsuccess = () => {
      db.close();
      resolve((req.result as BenchmarkSidebarSnapshot[] | undefined) ?? []);
    };
    req.onerror = () => {
      db.close();
      resolve([]);
    };
  });
}

async function saveBrowserBenchmarkSidebarResult(snapshot: BenchmarkSidebarSnapshot): Promise<void> {
  if (!isBrowserOnlyBenchmark(snapshot.path)) return;
  const db = await openBenchmarkDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    const tx = db.transaction(BENCHMARK_IDB_STORE, "readwrite");
    tx.objectStore(BENCHMARK_IDB_STORE).put(snapshot, snapshot.path);
    tx.oncomplete = () => {
      db.close();
      resolve();
    };
    tx.onerror = () => {
      db.close();
      resolve();
    };
  });
}

async function ensureBenchmarkSidebarSnapshot(): Promise<void> {
  if (benchmarkSidebarSnapshotLoaded || benchmarkSidebarResults.size > 0) return;
  const snapshot = await fetchJson<BenchmarkSidebarSnapshot[]>(
    "../benchmarks/results/playground-benchmark-sidebar.json",
  );
  const browserSnapshot = await loadBrowserBenchmarkSidebarResults();
  benchmarkSidebarSnapshotLoaded = true;
  for (const item of [...(snapshot ?? []), ...browserSnapshot]) {
    benchmarkSidebarResults.set(item.path, {
      wasmUs: item.wasmUs,
      jsUs: item.jsUs,
      deltaPct: (item.jsUs / item.wasmUs - 1) * 100,
    });
  }
}

async function loadBenchmarkJsFunctions(
  benchNames: string[],
): Promise<{ funcs: Record<string, Function>; dispose: () => void }> {
  const { entry } = program;
  const { [entry]: entrySource, ...others } = program.sources();
  const urlOf = (source: string): string => {
    const { outputText } = ts.transpileModule(source, {
      compilerOptions: { target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext },
    });
    return URL.createObjectURL(new Blob([outputText], { type: "text/javascript" }));
  };
  const urls = new Map(Object.entries(others).map(([path, source]) => [path, urlOf(source)]));
  const linked = entrySource!.replace(/(["'])(\.{1,2}\/[^"']+)\1/g, (text, _quote, specifier: string) => {
    const url = urls.get(resolveLocalExampleImport(entry, specifier) ?? "");
    return url ? JSON.stringify(url) : text;
  });
  const entryUrl = urlOf(linked);
  const dispose = (): void => [entryUrl, ...urls.values()].forEach((url) => URL.revokeObjectURL(url));
  try {
    const mod = await import(/* @vite-ignore */ entryUrl);
    const funcs = Object.fromEntries(
      benchNames.filter((name) => typeof mod[name] === "function").map((name) => [name, mod[name] as Function]),
    );
    return { funcs, dispose };
  } catch (err) {
    dispose();
    throw err;
  }
}

function t262BuildTree(cats: T262CategorySummary[]): T262TreeNode {
  const root: T262TreeNode = { name: "", fullPath: "", children: new Map(), categories: [] };
  for (const cat of cats) {
    const parts = cat.name.split("/");
    let node = root;
    for (let i = 0; i < parts.length; i++) {
      const seg = parts[i];
      const path = parts.slice(0, i + 1).join("/");
      if (!node.children.has(seg)) {
        node.children.set(seg, { name: seg, fullPath: path, children: new Map(), categories: [] });
      }
      node = node.children.get(seg)!;
    }
    node.categories.push(cat);
  }
  return root;
}

const t262ExpandedFolders = new Set<string>(["__ex_dom__"]);
let t262RenderGeneration = 0;

async function t262Render() {
  const examples = document.createDocumentFragment();
  const renderGeneration = ++t262RenderGeneration;
  const isStaleRender = () => renderGeneration !== t262RenderGeneration;
  const listFragment = document.createDocumentFragment();

  const filter = t262Filter.toLowerCase();

  // ── EXAMPLES section ──
  function renderExampleFile(group: ExampleGroup, example: Example, path: string, parent: HTMLElement) {
    const entry = document.createElement("div");
    entry.className = "t262-file" + (t262ActivePath === path ? " active" : "");
    entry.textContent = nameInGroup(group, path);
    entry.dataset.path = path;
    entry.addEventListener("click", async () => {
      if (await openExample(example, path)) await compileAndRun();
      closeMobileSidebarAfterSelection();
    });
    parent.appendChild(entry);
  }

  async function loadBenchmarkFile(bench: BenchmarkExample) {
    await openExample(benchmarkExample(bench.path));
    await compileAndRun();
    closeMobileSidebarAfterSelection();
  }

  function appendOutputFolder(parent: HTMLElement, paddingLeft = "22px") {
    const outputCategoryEl = document.createElement("div");
    outputCategoryEl.className = "t262-category";

    const outputHeaderEl = document.createElement("div");
    outputHeaderEl.className = "t262-cat-header t262-section-header-row";
    outputHeaderEl.style.paddingLeft = paddingLeft;

    const outputTitleEl = document.createElement("span");
    outputTitleEl.className = "t262-cat-name";
    outputTitleEl.textContent = "output";
    outputHeaderEl.appendChild(outputTitleEl);

    downloadWasmBtn.classList.add("output-section-btn");
    outputHeaderEl.appendChild(downloadWasmBtn);
    outputCategoryEl.appendChild(outputHeaderEl);

    const outputFilesEl = document.createElement("div");
    outputFilesEl.className = "t262-files";
    outputFilesEl.style.paddingLeft = `calc(${paddingLeft} + 12px)`;

    const outputEntries: Array<{ tabId: string; label: string }> = [
      { tabId: "wat-output", label: watFile.displayName },
      { tabId: "wasm-hex", label: wasmHexFile.displayName },
      { tabId: "modular-ts", label: modularFile.displayName },
    ];

    for (const entry of outputEntries) {
      const fileEl = document.createElement("div");
      fileEl.className = "t262-file";
      fileEl.textContent = entry.label;
      fileEl.dataset.path = entry.tabId;
      fileEl.addEventListener("click", () => {
        showOutputPanel(entry.tabId);
        closeMobileSidebarAfterSelection();
      });
      outputFilesEl.appendChild(fileEl);
    }

    outputCategoryEl.appendChild(outputFilesEl);
    parent.appendChild(outputCategoryEl);
  }

  function renderBenchmarkFile(bench: BenchmarkExample, parent: HTMLElement) {
    const entry = document.createElement("div");
    entry.className = "t262-file" + (t262ActivePath === bench.path ? " active" : "");
    entry.dataset.path = bench.path;
    entry.title = bench.description;
    const row = document.createElement("div");
    row.className = "bench-file-row";
    const runInlineBtn = document.createElement("button");
    runInlineBtn.className = "bench-run-btn";
    runInlineBtn.type = "button";
    runInlineBtn.innerHTML = "&#9654;";
    runInlineBtn.title = `Benchmark ${bench.name}`;
    runInlineBtn.disabled = benchBtn.disabled;
    runInlineBtn.addEventListener("click", async (ev) => {
      ev.stopPropagation();
      if (runInlineBtn.disabled) return;
      await loadBenchmarkFile(bench);
      await runBenchmark();
    });
    row.appendChild(runInlineBtn);
    const titleEl = document.createElement("div");
    titleEl.className = "bench-file-name";
    titleEl.textContent = bench.name;
    row.appendChild(titleEl);
    entry.appendChild(row);
    const result = benchmarkSidebarResults.get(bench.path);
    if (result) {
      const meter = document.createElement("div");
      meter.className = "bench-result";
      const clamped = Math.max(-100, Math.min(100, result.deltaPct));
      const fillWidth = Math.min(Math.abs(clamped), 100) / 2;
      const fillStart = clamped >= 0 ? 50 : 50 - fillWidth;
      const fillEnd = clamped >= 0 ? 50 + fillWidth : 50;
      const fillColor = clamped >= 0 ? "#3fb950" : "#f85149";
      meter.style.background = `linear-gradient(to right,
        rgba(248, 81, 73, 0.12) 0%,
        rgba(248, 81, 73, 0.12) 49.5%,
        rgba(255, 255, 255, 0.18) 49.5%,
        rgba(255, 255, 255, 0.18) 50.5%,
        rgba(63, 185, 80, 0.12) 50.5%,
        rgba(63, 185, 80, 0.12) 100%),
        linear-gradient(to right,
        transparent 0%,
        transparent ${fillStart}%,
        ${fillColor} ${fillStart}%,
        ${fillColor} ${fillEnd}%,
        transparent ${fillEnd}%,
        transparent 100%)`;
      const label = document.createElement("div");
      label.className = "bench-result-label";
      label.style.color = clamped >= 0 ? "#7ee787" : "#ff8e8a";
      const signed = `${result.deltaPct >= 0 ? "+" : ""}${result.deltaPct.toFixed(0)}%`;
      label.textContent = `${signed} vs JS`;
      entry.appendChild(meter);
      entry.appendChild(label);
    } else if (isBrowserOnlyBenchmark(bench.path)) {
      const label = document.createElement("div");
      label.className = "bench-result-label";
      label.textContent = "run in browser";
      entry.appendChild(label);
    }
    entry.addEventListener("click", async () => {
      await loadBenchmarkFile(bench);
    });
    parent.appendChild(entry);
  }

  const exampleGroups = EXAMPLE_GROUPS.map((group) => {
    const rows = group.examples.flatMap((example) =>
      [example.entry, ...(example.files ?? [])].map((path) => ({ example, path })),
    );
    const matches = (path: string) => nameInGroup(group, path).toLowerCase().includes(filter);
    return { group, rows: group.folder.includes(filter) ? rows : rows.filter(({ path }) => matches(path)) };
  }).filter(({ rows }) => rows.length > 0);
  if (exampleGroups.length > 0) {
    const exHeader = document.createElement("div");
    exHeader.className = "t262-section-header";
    exHeader.textContent = "EXAMPLES";
    examples.appendChild(exHeader);

    for (const { group, rows } of exampleGroups) {
      await renderTopFolder(group.folder, `__ex_${group.folder}__`, examples, (container) => {
        const filesEl = document.createElement("div");
        filesEl.className = "t262-files";
        filesEl.style.paddingLeft = "22px";
        for (const { example, path } of rows) renderExampleFile(group, example, path, filesEl);
        if (group.examples.some(({ entry }) => entry === program.entry)) appendOutputFolder(filesEl);
        container.appendChild(filesEl);
      });
      if (isStaleRender()) return;
    }
  }

  // The examples are local. Make them usable while the reports are downloading.
  test262Panel.querySelector(".example-list")!.replaceChildren(examples);
  await ensureBenchmarkSidebarSnapshot();
  if (isStaleRender()) return;
  const report = await t262LoadReport();
  if (isStaleRender()) return;

  // ── UNIT TESTS section ──
  const unitHeader = document.createElement("div");
  unitHeader.className = "t262-section-header";
  unitHeader.textContent = "UNIT TESTS";
  listFragment.appendChild(unitHeader);

  // Count total files in a tree node (recursively)
  function nodeFileCount(node: T262TreeNode): number {
    let count = 0;
    for (const cat of node.categories) count += cat.fileCount;
    for (const child of node.children.values()) count += nodeFileCount(child);
    return count;
  }

  // Check if a node or its descendants match the filter
  function nodeMatchesFilter(node: T262TreeNode, f: string): boolean {
    if (node.fullPath.toLowerCase().includes(f)) return true;
    for (const cat of node.categories) {
      if (cat.name.toLowerCase().includes(f) || cat.path.toLowerCase().includes(f)) return true;
      // Check cached file lists (if already loaded)
      const cached = t262FilesCache.get(cat.path);
      if (cached?.some((file) => file.toLowerCase().includes(f))) return true;
    }
    for (const child of node.children.values()) {
      if (nodeMatchesFilter(child, f)) return true;
    }
    return false;
  }

  const categoryStatsCache = new Map<string, { pass: number; fail: number; skip: number; compile_error: number }>();

  async function getCategoryStats(
    catPath: string,
  ): Promise<{ pass: number; fail: number; skip: number; compile_error: number }> {
    if (categoryStatsCache.has(catPath)) return categoryStatsCache.get(catPath)!;

    const direct = t262GetCategoryStats(catPath);
    if (direct) {
      categoryStatsCache.set(catPath, direct);
      return direct;
    }

    const lookup = await getFileResultLookup(catPath);
    const stats = { pass: 0, fail: 0, skip: 0, compile_error: 0 };
    for (const row of lookup.values()) {
      if (row.status === "pass") stats.pass++;
      else if (row.status === "fail") stats.fail++;
      else if (row.status === "skip") stats.skip++;
      else if (row.status === "compile_error") stats.compile_error++;
    }
    categoryStatsCache.set(catPath, stats);
    return stats;
  }

  // Aggregate stats for a tree node (sum across all categories in subtree)
  async function nodeStats(
    node: T262TreeNode,
  ): Promise<{ pass: number; fail: number; skip: number; ce: number; total: number }> {
    let pass = 0,
      fail = 0,
      skip = 0,
      ce = 0;
    for (const cat of node.categories) {
      const s = await getCategoryStats(cat.path);
      pass += s.pass;
      fail += s.fail;
      skip += s.skip;
      ce += s.compile_error;
    }
    for (const child of node.children.values()) {
      const cs = await nodeStats(child);
      pass += cs.pass;
      fail += cs.fail;
      skip += cs.skip;
      ce += cs.ce;
    }
    return { pass, fail, skip, ce, total: pass + fail + skip + ce };
  }

  // Build a stats badge HTML string
  function statsBadge(stats: { pass: number; fail: number; skip: number; ce: number; total: number }): string {
    if (!report || stats.total === 0) return "";
    const pct = stats.total > 0 ? (stats.pass / stats.total) * 100 : 0;
    const color = t262PassRateColor(pct);
    return `<span class="t262-cat-stats"><span class="t262-cat-bar"><span class="t262-cat-bar-fill" style="width:${pct.toFixed(0)}%;background:${color}"></span></span><span class="t262-cat-pct" style="color:${color}">${pct.toFixed(0)}%</span></span>`;
  }

  // Build a file-result lookup for a category (keyed by filename in test/ prefix form)
  const fileResultLookups = new Map<string, Map<string, T262FileResult>>();
  async function getFileResultLookup(catPath: string): Promise<Map<string, T262FileResult>> {
    if (fileResultLookups.has(catPath)) return fileResultLookups.get(catPath)!;
    let results = await t262LoadFileResults(catPath);
    if (results.length === 0) {
      const parts = catPath.split("/");
      while (parts.length > 1 && results.length === 0) {
        parts.pop();
        results = await t262LoadFileResults(parts.join("/"));
      }
    }
    const lookup = new Map<string, T262FileResult>();
    for (const r of results) {
      const key = normalizeT262ResultPath(r.file);
      if (!key.startsWith(`${catPath}/`)) continue;
      lookup.set(key, r);
    }
    fileResultLookups.set(catPath, lookup);
    return lookup;
  }

  // Render a tree node recursively
  async function renderNode(node: T262TreeNode, parent: HTMLElement, depth: number) {
    const sortedChildren = [...node.children.entries()].sort((a, b) => a[0].localeCompare(b[0]));

    for (const [, child] of sortedChildren) {
      if (filter && !nodeMatchesFilter(child, filter)) continue;

      const isLeaf = child.children.size === 0 && child.categories.length > 0;
      const folderKey = child.fullPath;
      const expanded = isLeaf ? t262ExpandedCats.has(child.categories[0]?.path) : t262ExpandedFolders.has(folderKey);

      const el = document.createElement("div");
      el.className = "t262-category";

      const headerEl = document.createElement("div");
      headerEl.className = "t262-cat-header";
      headerEl.style.paddingLeft = 10 + depth * 12 + "px";
      const count = nodeFileCount(child);
      const stats = await nodeStats(child);
      const badge = statsBadge(stats);
      headerEl.innerHTML = `<span class="t262-arrow">${expanded ? "&#9660;" : "&#9654;"}</span> <span class="t262-cat-name">${child.name}</span> <span class="t262-cat-count">(${count})</span>${badge}`;

      headerEl.addEventListener("click", async () => {
        if (isLeaf) {
          const catPath = child.categories[0]?.path;
          if (catPath) {
            if (t262ExpandedCats.has(catPath)) t262ExpandedCats.delete(catPath);
            else t262ExpandedCats.add(catPath);
          }
        } else {
          if (t262ExpandedFolders.has(folderKey)) t262ExpandedFolders.delete(folderKey);
          else t262ExpandedFolders.add(folderKey);
        }
        await t262Render();
      });

      el.appendChild(headerEl);

      if (expanded) {
        if (child.children.size > 0) {
          await renderNode(child, el, depth + 1);
        }
        for (const cat of child.categories) {
          // Lazy-load file list on demand (#868)
          const allFiles = await t262LoadFiles(cat.path);
          const displayFiles = filter ? allFiles.filter((f) => f.toLowerCase().includes(filter)) : allFiles;

          const filesEl = document.createElement("div");
          filesEl.className = "t262-files";
          filesEl.style.paddingLeft = 10 + (depth + 1) * 12 + "px";

          // Pre-load file results for this category if report is available
          const resultLookup = report ? await getFileResultLookup(cat.path) : null;

          for (const file of displayFiles) {
            const fileEl = document.createElement("div");
            const fileResult = resultLookup?.get(file);
            const statusClass = fileResult
              ? fileResult.status === "pass"
                ? " t262-file-pass"
                : fileResult.status === "fail"
                  ? " t262-file-fail"
                  : fileResult.status === "compile_error"
                    ? " t262-file-ce"
                    : fileResult.status === "skip"
                      ? " t262-file-skip"
                      : ""
              : "";
            fileEl.className = "t262-file" + statusClass + (file === t262ActivePath ? " active" : "");
            const statusHtml = fileResult ? t262StatusIcon(fileResult.status) : "";
            fileEl.innerHTML = statusHtml + t262FileName(file);
            fileEl.title = fileResult ? `${file} (${fileResult.status})` : file;
            fileEl.dataset.path = file;
            fileEl.addEventListener("click", () => {
              t262LoadAndShow(file, fileResult ?? null);
            });
            filesEl.appendChild(fileEl);
          }
          if (displayFiles.includes(t262ActivePath)) {
            appendOutputFolder(filesEl, `${10 + (depth + 1) * 12}px`);
          }
          el.appendChild(filesEl);
        }
      }

      parent.appendChild(el);
    }
  }

  // Helper to render a top-level folder
  async function renderTopFolder(
    name: string,
    folderKey: string,
    parent: HTMLElement | DocumentFragment,
    renderContents: (container: HTMLElement) => void | Promise<void>,
    summaryHtml?: string,
    onOpen?: () => void | Promise<void>,
  ) {
    if (filter && !name.toLowerCase().includes(filter)) {
      // Still render if contents might match — caller handles filtering
    }
    const expanded = t262ExpandedFolders.has(folderKey);
    const el = document.createElement("div");
    el.className = "t262-category";

    const headerEl = document.createElement("div");
    headerEl.className = "t262-cat-header";
    headerEl.innerHTML = `
      <div class="t262-top-header">
        <span class="t262-arrow">${expanded ? "&#9660;" : "&#9654;"}</span>
        <span class="t262-cat-name">${name}</span>
      </div>
      ${summaryHtml ?? ""}
    `;
    headerEl.addEventListener("click", async () => {
      const wasExpanded = t262ExpandedFolders.has(folderKey);
      if (wasExpanded) t262ExpandedFolders.delete(folderKey);
      else t262ExpandedFolders.add(folderKey);
      await t262Render();
      if (!wasExpanded && onOpen) await onOpen();
    });
    el.appendChild(headerEl);

    if (expanded) {
      await renderContents(el);
    }

    parent.appendChild(el);
  }

  // ── js2wasm folder (equivalence tests) ──
  const equivTests = await loadEquivIndex();
  const equivMatches = filter ? equivTests.filter((t) => t.name.toLowerCase().includes(filter)) : equivTests;
  if (!filter || equivMatches.length > 0 || "js2wasm test suite".includes(filter)) {
    await renderTopFolder(
      "js2wasm Test Suite",
      "__js2wasm__",
      listFragment,
      (container) => {
        const filesEl = document.createElement("div");
        filesEl.className = "t262-files";
        filesEl.style.paddingLeft = "22px";
        for (const t of equivMatches) {
          const path = `equiv:${t.index}`;
          const fileEl = document.createElement("div");
          fileEl.className = "t262-file" + (t262ActivePath === path ? " active" : "");
          fileEl.textContent = t.name;
          fileEl.title = t.name;
          fileEl.dataset.path = path;
          fileEl.addEventListener("click", async () => {
            const source = await loadEquivSource(t.index);
            setInputSourceModel("input/example.ts", source);
            revealSourceTab();
            t262SetActive(path);
            updateTabLabel("ts-source", t.name, undefined, tabTooltips["ts-source"]);
            await compileAndRun();
            closeMobileSidebarAfterSelection();
          });
          filesEl.appendChild(fileEl);
        }
        if (t262ActivePath.startsWith("equiv:")) {
          appendOutputFolder(filesEl);
        }
        container.appendChild(filesEl);
      },
      buildEquivSummaryHtml(equivTests.length),
    );
    if (isStaleRender()) return;
  }

  // ── test262 folder ──
  const cats = await t262LoadIndex();
  if (isStaleRender()) return;
  const tree = t262BuildTree(cats);
  const t262Matches = !filter || nodeMatchesFilter(tree, filter) || "ecmascript test suite".includes(filter);
  if (t262Matches) {
    await renderTopFolder(
      "ECMAScript Test Suite",
      "__test262__",
      listFragment,
      async (container) => {
        await renderNode(tree, container, 1);
      },
      report ? buildT262SummaryHtml(report.summary) : "",
    );
    if (isStaleRender()) return;
  }

  // ── npm compatibility suites ──
  const npmPackages = await loadNpmCompatPackages();
  if (isStaleRender()) return;
  if (!npmCompatDeepLinkApplied) {
    if (npmCompatRequestedPackage && npmPackages.some((pkg) => pkg.name === npmCompatRequestedPackage)) {
      t262ExpandedFolders.add(npmCompatFolderKey(npmCompatRequestedPackage));
    }
    npmCompatDeepLinkApplied = true;
  }
  const npmMatches = npmPackages.filter((pkg) => {
    const suite = npmCompatFallbackPlayground(pkg);
    return (
      !filter ||
      pkg.name.toLowerCase().includes(filter) ||
      suite.label.toLowerCase().includes(filter) ||
      suite.files.some((file) => file.path.toLowerCase().includes(filter))
    );
  });
  if (npmMatches.length > 0) {
    const npmHeader = document.createElement("div");
    npmHeader.className = "t262-section-header";
    npmHeader.textContent = "NPM COMPATIBILITY";
    listFragment.appendChild(npmHeader);

    for (const pkg of npmMatches) {
      const suite = npmCompatFallbackPlayground(pkg);
      const packageKey = npmCompatFolderKey(pkg.name);
      const packageMatches =
        !filter || pkg.name.toLowerCase().includes(filter) || suite.label.toLowerCase().includes(filter);
      const displayFiles = packageMatches
        ? suite.files
        : suite.files.filter((file) => file.path.toLowerCase().includes(filter));
      const packageLabel = pkg.version ? `${pkg.name}  v${pkg.version}` : pkg.name;
      await renderTopFolder(
        packageLabel,
        packageKey,
        listFragment,
        (container) => {
          const filesEl = document.createElement("div");
          filesEl.className = "t262-files";
          filesEl.style.paddingLeft = "22px";

          for (const file of displayFiles) {
            const activePath = npmCompatFileKey(pkg.name, file.path);
            const fileEl = document.createElement("div");
            fileEl.className = `t262-file${npmCompatStatusClass(file.status)}${
              t262ActivePath === activePath ? " active" : ""
            }`;
            fileEl.dataset.path = activePath;
            fileEl.innerHTML = t262StatusIcon(file.status);

            const pathEl = document.createElement("span");
            pathEl.className = "npm-file-path";
            pathEl.textContent = file.path;
            fileEl.appendChild(pathEl);

            if (file.total != null) {
              const resultEl = document.createElement("span");
              resultEl.className = "npm-file-result";
              resultEl.textContent = `${file.passed ?? 0}/${file.total}`;
              fileEl.appendChild(resultEl);
            }

            fileEl.title = file.error
              ? `${file.path} (${file.status})\n${file.error}`
              : `${file.path} (${file.status})`;
            fileEl.addEventListener("click", () => {
              void npmLoadAndShow(pkg.name, file);
            });
            filesEl.appendChild(fileEl);
          }

          if (displayFiles.length === 0) {
            const noteEl = document.createElement("div");
            noteEl.className = "t262-no-results";
            noteEl.textContent = suite.note ?? "No test files are available for this package yet.";
            filesEl.appendChild(noteEl);
          }
          if (t262ActivePath.startsWith(`npm:${pkg.name}:`)) appendOutputFolder(filesEl);
          container.appendChild(filesEl);
        },
        suite.summary.total > 0 ? buildSuiteSummaryHtml(suite.summary) : "",
      );
      if (isStaleRender()) return;
    }
  }

  // ── BENCHMARKS section ──
  const benchMatches = benchmarkExamples.filter(
    (bench) =>
      !filter ||
      "benchmark suite".includes(filter) ||
      bench.name.toLowerCase().includes(filter) ||
      bench.title.toLowerCase().includes(filter) ||
      bench.description.toLowerCase().includes(filter),
  );
  if (benchMatches.length > 0) {
    const benchHeader = document.createElement("div");
    benchHeader.className = "t262-section-header t262-section-header-row";
    const benchTitle = document.createElement("span");
    benchTitle.textContent = "BENCHMARKS";
    benchHeader.appendChild(benchTitle);
    benchBtn.classList.add("bench-section-btn");
    benchHeader.appendChild(benchBtn);
    listFragment.appendChild(benchHeader);

    await renderTopFolder("js2wasm Benchmark Suite", "__benchmarks__", listFragment, (container) => {
      const filesEl = document.createElement("div");
      filesEl.className = "t262-files";
      filesEl.style.paddingLeft = "22px";
      for (const bench of benchMatches) renderBenchmarkFile(bench, filesEl);
      if (benchMatches.some((bench) => bench.path === program.entry)) {
        appendOutputFolder(filesEl);
      }
      container.appendChild(filesEl);
    });
    if (isStaleRender()) return;
  }

  test262Panel.querySelector(".suite-list")!.replaceChildren(listFragment);
}

// Wire up the search input
const t262SearchInput = test262Panel.querySelector(".t262-search") as HTMLInputElement;
t262SearchInput.addEventListener("input", () => {
  if (t262Debounce) clearTimeout(t262Debounce);
  t262Debounce = setTimeout(() => {
    t262Filter = t262SearchInput.value;
    t262Render();
  }, 200);
});

// Lazy-load: render the test262 panel when it first becomes visible
let t262Loaded = false;

function loadTest262(): void {
  if (t262Loaded) return;
  t262Loaded = true;
  void t262Render();
}

function queueSidebarRefresh(): void {
  if (!t262Loaded) return;
  void t262Render();
}

// ─── AST explorer (acorn, compiled to Wasm by this compiler) ────────────────
const astExplorer = new AstExplorer();
let astLoadStarted = false;
let astDecorations: monaco.editor.IEditorDecorationsCollection | null = null;

function astHighlight(range: { start: number; end: number } | null): void {
  const editor = editorForTab("ts-source");
  if (!editor) return;
  astDecorations?.clear();
  // Ranges only refer to the editor's text when that is what got parsed.
  if (!range || !astExplorer.showsEditorSource) return;
  const model = inputFile.model;
  const start = model.getPositionAt(range.start);
  const end = model.getPositionAt(range.end);
  astDecorations = editor.createDecorationsCollection([
    {
      range: new monaco.Range(start.lineNumber, start.column, end.lineNumber, end.column),
      options: { className: "ast-source-highlight", isWholeLine: false },
    },
  ]);
}

astExplorer.onNodeHover = (range) => astHighlight(range);
astExplorer.onNodeSelect = (range) => {
  if (!astExplorer.showsEditorSource) return;
  const panelId = layout.findPanelForTab("ts-source");
  if (panelId) layout.switchTab(panelId, "ts-source");
  requestAnimationFrame(() => {
    const editor = editorForTab("ts-source");
    if (!editor) return;
    const start = inputFile.model.getPositionAt(range.start);
    const end = inputFile.model.getPositionAt(range.end);
    const sel = new monaco.Range(start.lineNumber, start.column, end.lineNumber, end.column);
    editor.setSelection(sel);
    editor.revealRangeInCenterIfOutsideViewport(sel);
  });
};

/**
 * The JavaScript the AST panel should parse.
 *
 * acorn parses JavaScript; the editor holds TypeScript. Erase the TS-only
 * syntax by blanking it with spaces, which keeps every remaining character at
 * its ORIGINAL offset — so a node's range still points at the editor text and
 * hover/click keep working. Constructs that need code generation rather than
 * deletion (enum, namespace, parameter properties) can't be blanked; those fall
 * back to a real transpile, which is correct JS at shifted offsets.
 */
function javascriptForAst(editorSource: string): { code: string; mapsToEditor: boolean } {
  try {
    const erased = eraseTypesPreservingOffsets(ts, editorSource, "playground.ts");
    if (erased && !erased.unsupported) return { code: erased.code, mapsToEditor: true };
  } catch {
    // A malformed source can trip the eraser's AST walk; transpile instead.
  }
  try {
    const out = ts.transpileModule(editorSource, {
      compilerOptions: { target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext, removeComments: false },
      reportDiagnostics: false,
    });
    return { code: out.outputText, mapsToEditor: false };
  } catch {
    // Give acorn the raw text and let it report the real syntax error.
    return { code: editorSource, mapsToEditor: true };
  }
}

/** Feed the explorer. Cheap when nothing changed. */
function updateAstPanel(): void {
  if (isPythonFile(inputFile.path)) return astExplorer.clear("This tab shows JavaScript and TypeScript only.");
  const { code, mapsToEditor } = javascriptForAst(inputFile.model.getValue());
  astExplorer.setSource(code, mapsToEditor);
}

/**
 * Keep the tree live while typing. Erasing types and parsing costs milliseconds
 * and needs no compile, so the panel follows the editor rather than the last
 * build.
 */
let astRefreshTimer: number | null = null;
function scheduleAstRefreshFromEditor(): void {
  if (astRefreshTimer !== null) window.clearTimeout(astRefreshTimer);
  astRefreshTimer = window.setTimeout(() => {
    astRefreshTimer = null;
    updateAstPanel();
  }, 250);
}

// Treemap
const treemap = new WasmTreemap(treemapPanel);

// Treemap click → pin cross-highlight
treemap.onNodeSelect = ({ name, fullPath }) => {
  const target = resolveTreemapTarget({ name, fullPath });
  if (target) handleHighlightClick(target, "treemap");
};

// ─── Cross-highlight state (declared early, used by layout callbacks) ────
interface HighlightTarget {
  name: string; // function name (no $) or section name
  treemapPath: string; // e.g. "code/fib", "import", "type"
  kind: "function" | "section" | "import";
}
type HighlightSource = "ts" | "wat" | "hex" | "treemap";

let xTarget: HighlightTarget | null = null;
let xSource: HighlightSource | null = null;
let xPinned = false;
let xDecos: monaco.editor.IEditorDecorationsCollection[] = [];
let xHexSpanDeco: monaco.editor.IEditorDecorationsCollection | null = null;
let xLastHoveredSpan: ByteSpan | null = null;
let xHoverTimer: ReturnType<typeof setTimeout> | null = null;

// Hex editor state (declared early, used by layout callbacks and editor handlers)
let lastWasmData: WasmData | null = null;
let lastWasmSpans: ByteSpan[] = [];
let pendingHexDecorations: monaco.editor.IModelDeltaDecoration[] = [];
let hexDecorationsCollection: monaco.editor.IEditorDecorationsCollection | null = null;
const wasmHexModel = fileMap.get("output/example.wasm")!.model;

// ─── Layout manager ─────────────────────────────────────────────────────

// Tab content definitions
interface EditorTabDef {
  kind: "editor";
  model: monaco.editor.ITextModel;
  readOnly: boolean;
  glyphMargin?: boolean;
}
interface DomTabDef {
  kind: "dom";
  element: HTMLElement;
}
type TabContentDef = EditorTabDef | DomTabDef;

const tabDefs: Record<string, TabContentDef> = {
  "ts-source": { kind: "editor", model: inputFile.model, readOnly: false },
  "wat-output": { kind: "editor", model: watFile.model, readOnly: true, glyphMargin: true },
  "wasm-hex": { kind: "editor", model: wasmHexFile.model, readOnly: true, glyphMargin: true },
  "modular-ts": { kind: "editor", model: modularFile.model, readOnly: true },
  errors: { kind: "dom", element: errorsPre },
  preview: { kind: "dom", element: previewPanel },
  console: { kind: "dom", element: consolePre },
  python: { kind: "dom", element: pythonPrompt.element },
  treemap: { kind: "dom", element: treemapPanel },
  ast: { kind: "dom", element: astExplorer.element },
  test262: { kind: "dom", element: test262Panel },
};

const sourceView = document.createElement("div");
sourceView.className = "source-view";

const layoutRoot = document.getElementById("layout-root")!;
const layout = new LayoutManager(layoutRoot);

// Register all tabs
layout.registerTab({ id: "ts-source", title: inputFile.displayName, kind: "editor" });
layout.registerTab({ id: "wat-output", title: watFile.displayName, kind: "editor", permanent: true });
layout.registerTab({ id: "wasm-hex", title: wasmHexFile.displayName, kind: "editor" });
layout.registerTab({ id: "modular-ts", title: modularFile.displayName, kind: "editor" });
layout.registerTab({ id: "errors", title: "Errors", kind: "dom" });
layout.registerTab({ id: "preview", title: "Preview", kind: "dom" });
layout.registerTab({ id: "console", title: "Console", kind: "dom" });
layout.registerTab({ id: "python", title: "Python", kind: "dom" });
layout.registerTab({ id: "treemap", title: "Treemap", kind: "dom" });
layout.registerTab({ id: "ast", title: "AST", kind: "dom" });
layout.registerTab({ id: "test262", title: "Test262", kind: "dom" });

// Mount callback: place content into panel
layout.onMount = (panelId: string, tabId: string, contentEl: HTMLElement) => {
  const def = tabDefs[tabId];
  if (!def) return;

  // Remove previous content from this panel
  while (contentEl.firstChild) contentEl.firstChild.remove();

  if (def.kind === "editor") {
    // Find or assign an editor slot for this panel
    let slot = editorSlots.find((s) => s.panelId === panelId);
    if (!slot) slot = editorSlots.find((s) => s.panelId === null);
    if (!slot) slot = createEditorSlot();
    slot.panelId = panelId;
    if (tabId === "ts-source") {
      sourceView.replaceChildren(tools, slot.wrapper);
      contentEl.appendChild(sourceView);
    } else contentEl.appendChild(slot.wrapper);
    // Restore view state, set model
    const vs = editorViewStates.get(tabId);
    slot.editor.setModel(def.model);
    slot.editor.updateOptions({ readOnly: def.readOnly, glyphMargin: def.glyphMargin ?? false });
    if (vs) slot.editor.restoreViewState(vs);
    requestAnimationFrame(() => slot!.editor.layout());
    // Apply hex decorations if this is the wasm hex tab
    if (tabId === "wasm-hex") applyHexDecorations();
    applyT262DecorationsToVisibleEditors();
    // Re-apply pinned cross-highlight
    if (xPinned && xTarget) {
      requestAnimationFrame(() => xReapplyPinned());
    }
  } else {
    contentEl.appendChild(def.element);
    if (tabId === "test262") loadTest262();
    if (tabId === "python") pythonPrompt.load();
    // Lazy-load the compiled acorn parser on first mount — it is a 370 KB
    // download, so no session that never opens the tab pays for it.
    if (tabId === "ast" && !astLoadStarted) {
      astLoadStarted = true;
      astExplorer.load().then(updateAstPanel, (error) => {
        astExplorer.clear(`Could not load the compiled parser: ${error instanceof Error ? error.message : error}`);
      });
    }
  }
};

// Unmount callback: save editor state before detach and release slot
layout.onUnmount = (panelId: string, tabId: string) => {
  const def = tabDefs[tabId];
  if (!def) return;
  if (def.kind === "editor") {
    const slot = editorSlots.find((s) => s.panelId === panelId);
    if (slot) {
      editorViewStates.set(tabId, slot.editor.saveViewState());
      slot.editor.setModel(null);
      slot.panelId = null;
    }
  }
};

layout.onCloseTab = (_panelId: string, tabId: string): boolean => {
  if (tabId !== "ts-source") return false;
  clearSourceEditor();
  return true;
};

// Layout changed: relayout editors
layout.onLayoutChanged = () => {
  for (const slot of editorSlots) {
    if (slot.panelId) slot.editor.layout();
  }
  mountPanelTabControls();
  updateTabSizes();
  syncMobileBottomPanel();
  syncSidebarToggleButton();
  syncPrimaryActionsPlacement();
};

// Load saved layout or use default
const allTabIds = new Set(Object.keys(tabDefs));
function loadResponsiveLayout(): void {
  const savedLayout = LayoutManager.loadLayout(allTabIds);
  layout.init(savedLayout ?? (mobileLayoutMedia.matches ? getMobileDefaultLayout() : getDefaultLayout()));
}

loadResponsiveLayout();
revealSourceTab();
mountPanelTabControls();
syncMobileBottomPanel();
syncPrimaryActionsPlacement();
syncResponsiveEditorOptions();

function syncSidebarToggleButton(): void {
  const sidebarVisible = mobileLayoutMedia.matches ? mobileSidebarOpen : layout.hasPanel("sidebar-left");
  panelSidebarToggleBtn?.classList.toggle("active", sidebarVisible);
  panelSidebarToggleBtn?.setAttribute("aria-pressed", sidebarVisible ? "true" : "false");
  panelSidebarToggleBtn?.setAttribute("aria-label", sidebarVisible ? "Hide file browser" : "Show file browser");
}

function toggleSidebar(): void {
  if (mobileLayoutMedia.matches) {
    toggleMobileSidebar();
  } else {
    layout.toggleSidebar();
  }
  syncSidebarToggleButton();
}

syncSidebarToggleButton();

// ─── Tab size labels ─────────────────────────────────────────────────────

const fmtSize = (b: number) => (b >= 1024 ? `${(b / 1024).toFixed(1)}k` : `${b}b`);

const tabTooltips: Record<string, string> = {
  "ts-source": "Source editor (.js / .ts / .py)",
  "wat-output": "WebAssembly Text Format (.wat)",
  "wasm-hex": "WebAssembly Binary (.wasm)",
  "modular-ts": "JavaScript (.js)",
};

function updateTabSizes() {
  for (const [tabId, filePath] of Object.entries(tabToFile)) {
    const file = fileMap.get(filePath);
    if (!file) continue;
    const baseTitle = file.displayName || tabId;

    if (tabId === "wat-output") {
      updateTabLabel(tabId, baseTitle, undefined, tabTooltips[tabId]);
      continue;
    }

    const raw = file.binarySize ?? new TextEncoder().encode(file.model.getValue()).length;
    if (raw === 0) {
      updateTabLabel(tabId, baseTitle, undefined, tabTooltips[tabId]);
      continue;
    }

    updateTabLabel(tabId, baseTitle, undefined, tabTooltips[tabId]);

    // Compute gzip size async
    const model = file.model;
    const version = model.getVersionId();
    const gzInput = file.binaryData ?? new TextEncoder().encode(file.model.getValue());
    gzipSize(gzInput)
      .then((gz) => {
        if (gz === null || file.model !== model || model.getVersionId() !== version || file.displayName !== baseTitle)
          return;
        const optimized = file.optimizedGzipSize ? ` (${fmtSize(file.optimizedGzipSize)} optimized)` : "";
        updateTabLabel(tabId, baseTitle, `${fmtSize(gz)} gz${optimized}`, tabTooltips[tabId]);
      })
      .catch(() => {});
  }
}

function updateTabLabel(tabId: string, text: string, meta?: string, tooltip?: string) {
  layout.updateTabTitle(tabId, text);
  const el = layout.getTabElement(tabId);
  if (el) {
    const label = el.querySelector(".panel-tab-label");
    if (label) label.textContent = text;
    let metaEl = el.querySelector(".panel-tab-meta") as HTMLElement | null;
    const closeBtn = el.querySelector(".close-btn");
    if (meta) {
      if (!metaEl) {
        metaEl = document.createElement("span");
        metaEl.className = "panel-tab-meta";
        if (closeBtn) {
          el.insertBefore(metaEl, closeBtn);
        } else {
          el.appendChild(metaEl);
        }
      }
      metaEl.textContent = meta;
    } else {
      metaEl?.remove();
    }
    if (tooltip) {
      el.title = tooltip;
      if (label instanceof HTMLElement) label.title = tooltip;
    }
  }
}

updateTabSizes();

// Convenience functions replacing old tab management
function openFileTab(path: string) {
  const tabId = fileToTab[path];
  if (!tabId) return;
  const panelId = layout.findPanelForTab(tabId);
  if (panelId) layout.switchTab(panelId, tabId);
}

function revealSourceTab(): void {
  const panelId = layout.findPanelForTab("ts-source");
  if (panelId) layout.switchTab(panelId, "ts-source");
  requestAnimationFrame(() => {
    editorForTab("ts-source")?.focus();
  });
}

function showOutputPanel(name: string) {
  const panelId = layout.findPanelForTab(name);
  if (panelId) layout.switchTab(panelId, name);
}

function clearSourceEditor(): void {
  clearT262FailureAnnotations();
  setInputSourceModel("input/example.js", "");
  runOnEdit = true;
  t262SetActive(inputFile.path);
  lastResult = null;
  forgetOptimizedSize();
  consolePre.textContent = "";
  errorsPre.textContent = "";
  previewPanel.innerHTML = "";
  timingSpan.textContent = "";
  runBtn.disabled = false;
  benchBtn.disabled = true;
  downloadWasmBtn.disabled = true;
  clearGeneratedFiles();
  updateTabLabel("ts-source", "example.js", undefined, tabTooltips["ts-source"]);
  updateTabSizes();
  queueSidebarRefresh();
}

// ─── Cross-highlight functions ───────────────────────────────────────────

function xClearDecorations() {
  for (const d of xDecos) d.clear();
  xDecos = [];
  treemap.highlightNode(null);
}

/** Highlight all visible editors for a target (except the source view) */
function xHighlightEditors(target: HighlightTarget, pinned: boolean, source: HighlightSource) {
  const cls = pinned ? "cross-highlight-pinned" : "cross-highlight";

  for (const slot of editorSlots) {
    if (!slot.panelId) continue;
    const activeTab = layout.getActiveTabForPanel(slot.panelId);
    if (!activeTab) continue;
    const model = slot.editor.getModel();

    // TS source editor
    if (model === inputFile.model && source !== "ts" && target.kind === "function") {
      const line = findTsSourceLine(inputFile.model, target.name);
      if (line) {
        xDecos.push(
          slot.editor.createDecorationsCollection([
            {
              range: new monaco.Range(line, 1, line, 1),
              options: { className: cls, isWholeLine: true },
            },
          ]),
        );
        slot.editor.revealLineInCenter(line);
      }
    }

    // Hex editor
    if (model === wasmHexFile.model && source !== "hex") {
      const range = hexRangeForNode(target.name, target.treemapPath);
      if (range) {
        xDecos.push(
          slot.editor.createDecorationsCollection([
            {
              range,
              options: { className: cls, isWholeLine: true },
            },
          ]),
        );
        slot.editor.revealRangeInCenter(range);
      }
    }

    // WAT editor
    if (model === watFile.model && source !== "wat") {
      const watLine = watLineForNode(target.name, target.treemapPath);
      if (watLine) {
        const range = new monaco.Range(watLine.start, 1, watLine.end, 1);
        xDecos.push(
          slot.editor.createDecorationsCollection([
            {
              range,
              options: { className: cls, isWholeLine: true },
            },
          ]),
        );
        slot.editor.revealRangeInCenter(range);
      }
    }
  }
}

/** Re-apply pinned highlight (called after tab switch or layout change) */
function xReapplyPinned() {
  if (!xPinned || !xTarget) return;
  xClearDecorations();
  xHighlightEditors(xTarget, true, "treemap"); // highlight all editors
  treemap.highlightNode(xTarget.treemapPath);
}

const X_HOVER_DELAY = 500; // ms before hover highlight kicks in

function setHighlightTarget(target: HighlightTarget | null, source: HighlightSource) {
  if (xPinned) return;

  // Cancel any pending hover
  if (xHoverTimer !== null) {
    clearTimeout(xHoverTimer);
    xHoverTimer = null;
  }

  if (target?.name === xTarget?.name && source === xSource) return;

  if (!target) {
    // Clear decorations but don't jump back
    xClearDecorations();
    xTarget = null;
    xSource = null;
    return;
  }

  // Delay before applying the highlight
  xHoverTimer = setTimeout(() => {
    xHoverTimer = null;
    if (xPinned) return;
    xClearDecorations();
    xTarget = target;
    xSource = source;
    xHighlightEditors(target, false, source);
    if (source !== "treemap") treemap.highlightNode(target.treemapPath);
  }, X_HOVER_DELAY);
}

function handleHighlightClick(target: HighlightTarget | null, source: HighlightSource) {
  if (!target) return;
  if (xPinned && xTarget?.name === target.name) {
    // Unpin
    xPinned = false;
    xTarget = null;
    xSource = null;
    xClearDecorations();
    return;
  }
  // Pin
  xPinned = false;
  setHighlightTarget(target, source);
  // Upgrade to pinned
  xClearDecorations();
  xHighlightEditors(target, true, source);
  treemap.highlightNode(target.treemapPath);
  xPinned = true;
}

// Resolver: hex byte offset → target
function resolveHexTarget(offset: number): HighlightTarget | null {
  if (!lastWasmData) return null;
  const func = findFuncBodyAt(offset);
  if (func) return { name: func.name, treemapPath: `code/${func.name}`, kind: "function" };
  const section = findSectionAt(offset);
  if (section) {
    const name = section.customName ?? section.name;
    return { name, treemapPath: name, kind: "section" };
  }
  return null;
}

// Resolver: WAT line → target
function resolveWatTarget(lineNumber: number): HighlightTarget | null {
  const funcName = findEnclosingWatFunc(watFile.model, lineNumber);
  if (funcName) {
    const name = funcName.replace(/^\$/, "");
    return { name, treemapPath: `code/${name}`, kind: "function" };
  }
  return null;
}

// Resolver: treemap node → target
function resolveTreemapTarget(node: { name: string; fullPath: string }): HighlightTarget | null {
  if (node.fullPath.startsWith("code/")) return { name: node.name, treemapPath: node.fullPath, kind: "function" };
  if (node.fullPath.startsWith("import/")) return { name: node.name, treemapPath: node.fullPath, kind: "import" };
  return { name: node.name, treemapPath: node.fullPath, kind: "section" };
}

// Resolver: TS line → target
function resolveTsTarget(lineNumber: number): HighlightTarget | null {
  const name = findEnclosingTsFunc(inputFile.model, lineNumber);
  if (name) return { name, treemapPath: `code/${name}`, kind: "function" };
  return null;
}

// ─── Hex span highlight (orthogonal to cross-highlight) ─────────────────

function applyHexSpanHighlight(offset: number, ed: monaco.editor.IStandaloneCodeEditor) {
  const span = findSpanAt(offset);
  if (span && span === xLastHoveredSpan) return;
  xLastHoveredSpan = span;
  if (xHexSpanDeco) {
    xHexSpanDeco.clear();
    xHexSpanDeco = null;
  }
  if (span) {
    const section = findSectionAt(span.offset);
    const cssKey = section ? sectionCssKey(section) : "header";
    xHexSpanDeco = ed.createDecorationsCollection(spanHighlightDecorations(span, `hex-span-hover-${cssKey}`));
  }
}

function clearHexSpanHighlight() {
  if (xHexSpanDeco) {
    xHexSpanDeco.clear();
    xHexSpanDeco = null;
  }
  xLastHoveredSpan = null;
}

// ─── Event handlers ─────────────────────────────────────────────────────

// Treemap hover
treemap.onNodeHover = (node) => {
  if (!node) {
    setHighlightTarget(null, "treemap");
    return;
  }
  setHighlightTarget(resolveTreemapTarget(node), "treemap");
};

/** Find the hex byte range (as Monaco Range) for a treemap node */
function hexRangeForNode(name: string, fullPath: string): monaco.Range | null {
  if (!lastWasmData) return null;

  // Function body
  const funcBody = lastWasmData.functionBodies.find((_fb, i) => {
    const fname = lastWasmData!.functionNames.get(i + lastWasmData!.importFuncCount);
    return fname === name;
  });
  if (funcBody) {
    const start = byteToPos(funcBody.offset);
    const end = byteToPos(funcBody.offset + funcBody.totalSize - 1);
    return new monaco.Range(start.lineNumber, 1, end.lineNumber, 999);
  }

  // Section
  const section = lastWasmData.sections.find((s) => s.name === name || s.customName === name);
  if (section) {
    const startLine = Math.floor(section.offset / 16) + 1;
    const endLine = Math.floor((section.offset + section.totalSize - 1) / 16) + 1;
    return new monaco.Range(startLine, 1, endLine, 999);
  }

  // Import module group (e.g. "env" inside "import")
  if (fullPath.startsWith("import/") && !name.match(/\[/)) {
    const importSection = lastWasmData.sections.find((s) => s.name === "import");
    if (importSection) {
      const startLine = Math.floor(importSection.offset / 16) + 1;
      const endLine = Math.floor((importSection.offset + importSection.totalSize - 1) / 16) + 1;
      return new monaco.Range(startLine, 1, endLine, 999);
    }
  }

  return null;
}

/** Find the WAT line range for a treemap node */
function watLineForNode(name: string, fullPath: string): { start: number; end: number } | null {
  const watText = fileMap.get("output/example.wat")!.model.getValue();

  // Function — find (func $name and its closing paren
  const funcPattern = `(func $${name}`;
  let idx = watText.indexOf(funcPattern);
  if (idx !== -1) {
    const startLine = watText.substring(0, idx).split("\n").length;
    // Find the end of this func by looking for the next top-level (func or end of module
    const afterFunc = watText.indexOf("\n  (func ", idx + funcPattern.length);
    const endIdx = afterFunc !== -1 ? afterFunc : watText.lastIndexOf(")");
    const endLine = watText.substring(0, endIdx).split("\n").length;
    return { start: startLine, end: endLine };
  }

  // Section-level: find section keyword in WAT
  const sectionKeywords: Record<string, string> = {
    type: "(type ",
    import: "(import ",
    func: "(func ",
    export: "(export ",
    global: "(global ",
    table: "(table ",
    memory: "(memory ",
    element: "(elem ",
  };
  const kw = sectionKeywords[name];
  if (kw) {
    const lines = watText.split("\n");
    let start = -1,
      end = -1;
    for (let i = 0; i < lines.length; i++) {
      if (lines[i].trimStart().startsWith(kw)) {
        if (start === -1) start = i + 1;
        end = i + 1;
      }
    }
    if (start !== -1) return { start, end };
  }

  // Import module match
  if (fullPath.startsWith("import/")) {
    const pattern = `(import "${name}"`;
    idx = watText.indexOf(pattern);
    if (idx !== -1) {
      const lines = watText.split("\n");
      let start = -1,
        end = -1;
      for (let i = 0; i < lines.length; i++) {
        if (lines[i].includes(`(import "${name}"`)) {
          if (start === -1) start = i + 1;
          end = i + 1;
        }
      }
      if (start !== -1) return { start, end };
    }
  }

  // Individual import
  const importMatch = name.match(/^(.+)\s+\[(\w+)\]$/);
  if (importMatch) {
    idx = watText.indexOf(`"${importMatch[1]}"`);
    if (idx !== -1) {
      const line = watText.substring(0, idx).split("\n").length;
      return { start: line, end: line };
    }
  }

  return null;
}

// (Old tab management removed — handled by LayoutManager)

// ─── Compile helpers ────────────────────────────────────────────────────
/** The lines that load the program's files and compile them. */
function compileCall(request: SizeRequest): string {
  const { entry, sources } = request;
  const folder = entry.slice(0, entry.lastIndexOf("/") + 1);
  const names = Object.keys(program.sources()).map((path) => path.slice(folder.length));
  const imports = names.map((name, index) => `import file${index} from "./${name}?raw";`);
  const files = names.map((name, index) => {
    const original = program.model(folder + name).getValue();
    const extra = sources[folder + name]!.slice(original.length);
    return `  "${name}": file${index}${extra ? " + " + JSON.stringify(extra) : ""},`;
  });
  if (!program.has(entry)) files.push(`  "${entry.slice(folder.length)}": ${JSON.stringify(sources[entry])},`);
  return `import { compileMulti } from "@loopdive/js2";
${imports.join("\n")}

const files = {
${files.join("\n")}
};
const result = await compileMulti(files, "${entry.slice(folder.length)}", { target: "${selectedBackend().target}" });`;
}

function generateModularOutput(result: CompileResult, request: SizeRequest): string {
  const requires = new Set((result.capabilityRequirements ?? []).map(({ id }) => id));
  const services = requires.has("clock") ? "{ dateNow: () => Date.now() }" : "undefined";
  const page = requires.has("page") ? ', { domRoot: document.querySelector("#app") }' : "";
  const imports =
    requires.size > 0 ? `buildCompiledImports(result, ${services}${page})` : "buildCompiledImports(result)";
  // Parse "export declare function name(params): ret;" into JSDoc-annotated exports
  const exportLines = [...(result.dts ?? "").matchAll(/^export declare function (\w+)\(([^)]*)\):\s*(.+);$/gm)].map(
    ([, name, params, ret]) => `/** @type {(${params}) => ${ret}} */\nexport const ${name} = program.${name};`,
  );
  const exports = exportLines.length > 0 ? exportLines.join("\n\n") : "export default program;";

  return `import { buildCompiledImports, wrapCompiledExports } from "@loopdive/js2/runtime";
${compileCall(request)}

if (!result.success) {
  throw new Error(
    result.errors.map((e) => \`L\${e.line}:\${e.column} [\${e.severity}] \${e.message}\`).join("\\n"),
  );
}

const imports = ${imports};
const { instance } = await WebAssembly.instantiate(result.binary, imports);
imports.setInstance?.(instance);
const program = wrapCompiledExports(result, instance);

${exports}
`;
}

// ─── Hex viewer annotations ─────────────────────────────────────────────

function sectionCssKey(section: WasmSection): string {
  const key = section.customName ? "custom" : section.name;
  return key in SECTION_COLORS ? key : "header";
}

// Generate hex viewer CSS from treemap SECTION_COLORS
{
  const style = document.createElement("style");
  const rules: string[] = [];
  for (const [name, [r, g, b]] of Object.entries(SECTION_COLORS)) {
    // Subtle dark background tint derived from the section color (two alternating shades)
    const bg0 = `rgb(${Math.round(r * 0.15)},${Math.round(g * 0.15)},${Math.round(b * 0.15)})`;
    const bg1 = `rgb(${Math.round(r * 0.22)},${Math.round(g * 0.22)},${Math.round(b * 0.22)})`;
    rules.push(`.hex-sec-${name} { background: ${bg0} !important; }`);
    rules.push(`.hex-sec-${name}-alt { background: ${bg1} !important; }`);
    // Label color: brighter version of the section color
    const lc = `rgb(${Math.min(255, r + 60)},${Math.min(255, g + 60)},${Math.min(255, b + 60)})`;
    rules.push(`.hex-sec-label-${name} { color: ${lc}; }`);
    // Span hover: brighter + more saturated version of section color, with boosted text
    const hoverBg = `rgba(${Math.min(255, Math.round(r * 1.2))},${Math.min(255, Math.round(g * 1.2))},${Math.min(255, Math.round(b * 1.2))},0.25)`;
    rules.push(`.hex-span-hover-${name} { background: ${hoverBg} !important; }`);
  }
  rules.push(`.hex-dim { color: #444 !important; }`);
  rules.push(`.hex-hover-highlight { background: rgba(255,255,255,0.06) !important; }`);
  // Per-section brightness-scaled hex byte colors and ASCII tints
  for (const [name, [r, g, b]] of Object.entries(SECTION_COLORS)) {
    // ASCII chars tinted with section color
    const asc = `rgb(${Math.min(255, Math.round(r * 0.6 + 120))},${Math.min(255, Math.round(g * 0.6 + 120))},${Math.min(255, Math.round(b * 0.6 + 120))})`;
    rules.push(`.hex-asc-${name} { color: ${asc} !important; }`);
    // Brightness levels 0-10: near-background → section color → white
    const bgVal = 35;
    const midR = Math.min(255, r + 80),
      midG = Math.min(255, g + 80),
      midB = Math.min(255, b + 80);
    for (let i = 0; i <= 10; i++) {
      const t = i / 10;
      let cr: number, cg: number, cb: number;
      if (t <= 0.5) {
        const s = t * 2;
        cr = Math.round(bgVal + s * (midR - bgVal));
        cg = Math.round(bgVal + s * (midG - bgVal));
        cb = Math.round(bgVal + s * (midB - bgVal));
      } else {
        const s = (t - 0.5) * 2;
        cr = Math.round(midR + s * (255 - midR));
        cg = Math.round(midG + s * (255 - midG));
        cb = Math.round(midB + s * (255 - midB));
      }
      rules.push(`.hex-b${i}-${name} { color: rgb(${cr},${cg},${cb}) !important; }`);
    }
  }
  // Must come AFTER hex-b* so it wins the cascade
  rules.push(`.hex-span-text { color: #fff !important; }`);
  style.textContent = rules.join("\n");
  document.head.appendChild(style);
}

// Hex line layout: "OFFSET  HEX_DATA  ASCII  LABEL"
// Columns:          1..8  10..56    59..74  77+
const HEX_DATA_COL = 10; // after "XXXXXXXX  "
const HEX_ASCII_COL = 59; // after 47 hex chars + 2 spaces
const HEX_LABEL_COL = 77; // after 16 ascii chars + 2 spaces

/** Map a byte offset → Monaco editor position in the hex dump */
function byteToPos(offset: number): monaco.IPosition {
  return {
    lineNumber: Math.floor(offset / 16) + 1,
    column: HEX_DATA_COL + (offset % 16) * 3 + 1,
  };
}

/** Map a Monaco position in the hex dump → byte offset */
function posToByteOffset(line: number, col: number): number | null {
  const byteInLine = Math.floor((col - HEX_DATA_COL) / 3);
  if (byteInLine < 0 || byteInLine > 15) return null;
  return (line - 1) * 16 + byteInLine;
}

/** Build per-line labels for the hex dump first column */
function buildHexLineLabels(wasmData: WasmData, totalLines: number): string[] {
  const labels = new Array<string>(totalLines).fill("");

  // Header (line 0 = first line)
  labels[0] = "HEADER";

  // Section lines
  for (const section of wasmData.sections) {
    const label = section.customName ? `${section.name}:${section.customName}` : section.name;
    const startLine = Math.floor(section.offset / 16);
    const endLine = Math.floor((section.offset + section.totalSize - 1) / 16);
    for (let l = startLine; l <= Math.min(endLine, totalLines - 1); l++) {
      labels[l] = label;
    }
  }

  // Function bodies override code section labels
  for (const fb of wasmData.functionBodies) {
    const funcName = wasmData.functionNames.get(fb.index + wasmData.importFuncCount) ?? `func[${fb.index}]`;
    const startLine = Math.floor(fb.offset / 16);
    const endLine = Math.floor((fb.offset + fb.totalSize - 1) / 16);
    for (let l = startLine; l <= Math.min(endLine, totalLines - 1); l++) {
      labels[l] = `$${funcName}`;
    }
  }

  return labels;
}

function annotateHexEditor(bin: Uint8Array, wasmData: WasmData, lineLabels: string[]) {
  const decorations: monaco.editor.IModelDeltaDecoration[] = [];
  const totalLines = Math.ceil(bin.length / 16);

  // Build per-byte section map: byteOffset → cssKey
  const byteSectionMap = new Uint8Array(bin.length); // index into sectionKeys[]
  const sectionKeys = ["header"];
  const sectionKeyIndex = new Map<string, number>([["header", 0]]);
  function getSectionKeyIdx(key: string): number {
    let idx = sectionKeyIndex.get(key);
    if (idx == null) {
      idx = sectionKeys.length;
      sectionKeys.push(key);
      sectionKeyIndex.set(key, idx);
    }
    return idx;
  }
  // Header: bytes 0-7
  for (let i = 0; i < Math.min(8, bin.length); i++) byteSectionMap[i] = 0;
  // Sections
  for (const section of wasmData.sections) {
    const idx = getSectionKeyIdx(sectionCssKey(section));
    const end = Math.min(section.offset + section.totalSize, bin.length);
    for (let i = section.offset; i < end; i++) byteSectionMap[i] = idx;
  }

  // Build per-byte span alternation: 0 or 1 toggling on each span boundary
  const byteSpanAlt = new Uint8Array(bin.length);
  {
    let alt = 0;
    let spanIdx = 0;
    for (let i = 0; i < bin.length; i++) {
      // Advance to the span covering this byte
      while (spanIdx < lastWasmSpans.length && i >= lastWasmSpans[spanIdx].offset + lastWasmSpans[spanIdx].length) {
        spanIdx++;
        alt ^= 1;
      }
      byteSpanAlt[i] = alt;
    }
  }

  // Per-line decorations (byte-precise section backgrounds, labels, brightness)
  for (let l = 0; l < totalLines; l++) {
    const lineNum = l + 1;
    const lineStart = l * 16;
    const lineEnd = Math.min(lineStart + 16, bin.length);
    const slice = bin.subarray(lineStart, lineEnd);

    // Section background: emit one decoration per contiguous run of same section+span-alt
    let runStart = 0;
    let runKey = byteSectionMap[lineStart];
    let runAlt = byteSpanAlt[lineStart];
    for (let b = 1; b <= slice.length; b++) {
      const key = b < slice.length ? byteSectionMap[lineStart + b] : -1;
      const alt = b < slice.length ? byteSpanAlt[lineStart + b] : -1;
      if (key !== runKey || alt !== runAlt) {
        const base = `hex-sec-${sectionKeys[runKey]}`;
        const cls = runAlt ? `${base}-alt` : base;
        // Background spans the hex columns for this byte run
        const colStart = HEX_DATA_COL + runStart * 3 + 1;
        const colEnd = HEX_DATA_COL + (b - 1) * 3 + 3; // include last byte's 2 hex chars
        decorations.push({
          range: new monaco.Range(lineNum, colStart, lineNum, colEnd),
          options: { className: cls },
        });
        // Also color the corresponding ASCII columns
        decorations.push({
          range: new monaco.Range(lineNum, HEX_ASCII_COL + runStart + 1, lineNum, HEX_ASCII_COL + b + 1),
          options: { className: cls },
        });
        // Offset column gets the color of the first byte on the line
        if (runStart === 0) {
          decorations.push({
            range: new monaco.Range(lineNum, 1, lineNum, 9),
            options: { className: cls },
          });
        }
        runStart = b;
        runKey = key as number;
        runAlt = alt as number;
      }
    }

    // Color the label text (last column)
    const label = lineLabels[l];
    if (label) {
      // Label color matches the last section on this line
      const lastKey = sectionKeys[byteSectionMap[lineEnd - 1]];
      decorations.push({
        range: new monaco.Range(lineNum, HEX_LABEL_COL + 1, lineNum, HEX_LABEL_COL + 1 + label.length),
        options: { inlineClassName: `hex-sec-label-${lastKey}` },
      });
    }

    // Dim leading zeros in the offset column
    const offsetStr = (l * 16).toString(16).padStart(8, "0");
    const firstNonZero = offsetStr.search(/[^0]/);
    const zeroCount = firstNonZero === -1 ? 8 : firstNonZero;
    if (zeroCount > 0) {
      decorations.push({
        range: new monaco.Range(lineNum, 1, lineNum, 1 + zeroCount),
        options: { inlineClassName: "hex-dim" },
      });
    }

    // Brightness-scaled hex bytes + ascii coloring (section-tinted)
    for (let b = 0; b < slice.length; b++) {
      const v = slice[b];
      const secName = sectionKeys[byteSectionMap[lineStart + b]];
      const hexCol = HEX_DATA_COL + b * 3 + 1;
      const bright = v === 0 ? 0 : Math.max(1, Math.round((v / 255) * 10));
      decorations.push({
        range: new monaco.Range(lineNum, hexCol, lineNum, hexCol + 2),
        options: { inlineClassName: `hex-b${bright}-${secName}` },
      });

      const ascCol = HEX_ASCII_COL + b + 1;
      const cls = v >= 32 && v < 127 ? `hex-asc-${secName}` : "hex-dim";
      decorations.push({
        range: new monaco.Range(lineNum, ascCol, lineNum, ascCol + 1),
        options: { inlineClassName: cls },
      });
    }
  }

  pendingHexDecorations = decorations;
  applyHexDecorations();
}

/** Apply hex decorations to whichever editor currently shows the wasm hex model */
function applyHexDecorations() {
  const wasmModel = fileMap.get("output/example.wasm")!.model;
  if (pendingHexDecorations.length === 0) return;
  // Find editor slot currently displaying the hex model
  const slot = editorSlots.find((s) => s.panelId && s.editor.getModel() === wasmModel);
  if (!slot) return;
  if (hexDecorationsCollection) {
    hexDecorationsCollection.clear();
  }
  hexDecorationsCollection = slot.editor.createDecorationsCollection(pendingHexDecorations);
}

// ─── Span lookup helpers ────────────────────────────────────────────────

/** Binary search for the span containing `offset` */
function findSpanAt(offset: number): ByteSpan | null {
  const spans = lastWasmSpans;
  let lo = 0,
    hi = spans.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const s = spans[mid];
    if (offset < s.offset) hi = mid - 1;
    else if (offset >= s.offset + s.length) lo = mid + 1;
    else return s;
  }
  return null;
}

/** Find which section a byte offset belongs to */
function findSectionAt(offset: number): WasmSection | null {
  if (!lastWasmData) return null;
  for (const s of lastWasmData.sections) {
    if (offset >= s.offset && offset < s.offset + s.totalSize) return s;
  }
  return null;
}

/** Find which function body a byte offset belongs to */
function findFuncBodyAt(offset: number): { name: string; fb: WasmFunctionBody } | null {
  if (!lastWasmData) return null;
  for (const fb of lastWasmData.functionBodies) {
    if (offset >= fb.offset && offset < fb.offset + fb.totalSize) {
      const name = lastWasmData.functionNames.get(fb.index + lastWasmData.importFuncCount) ?? `func[${fb.index}]`;
      return { name, fb };
    }
  }
  return null;
}

/** Build decorations highlighting a span across hex, ascii, offset, and label columns */
function spanHighlightDecorations(s: ByteSpan, className: string): monaco.editor.IModelDeltaDecoration[] {
  const decs: monaco.editor.IModelDeltaDecoration[] = [];
  const spanEnd = s.offset + s.length;
  const firstLine = Math.floor(s.offset / 16);
  const lastLine = Math.floor((spanEnd - 1) / 16);

  for (let line = firstLine; line <= lastLine; line++) {
    const lineNum = line + 1;
    const lineByteStart = line * 16;
    // Clamp span range to this line's 16-byte window
    const bStart = Math.max(s.offset, lineByteStart) - lineByteStart; // 0..15
    const bEnd = Math.min(spanEnd, lineByteStart + 16) - lineByteStart; // 1..16

    // Hex column: from first byte's hex pos to last byte's hex pos + 2
    const hexColStart = HEX_DATA_COL + bStart * 3 + 1;
    const hexColEnd = HEX_DATA_COL + (bEnd - 1) * 3 + 3;
    decs.push({
      range: new monaco.Range(lineNum, hexColStart, lineNum, hexColEnd),
      options: { className, inlineClassName: "hex-span-text" },
    });

    // ASCII column: corresponding characters
    const ascStart = HEX_ASCII_COL + bStart + 1;
    const ascEnd = HEX_ASCII_COL + bEnd + 1;
    decs.push({
      range: new monaco.Range(lineNum, ascStart, lineNum, ascEnd),
      options: { className, inlineClassName: "hex-span-text" },
    });

    // Offset column (cols 1..8) — highlight on every affected line
    decs.push({
      range: new monaco.Range(lineNum, 1, lineNum, 9),
      options: { className },
    });

    // Label column — highlight on every affected line
    decs.push({
      range: new monaco.Range(lineNum, HEX_LABEL_COL + 1, lineNum, 999),
      options: { className },
    });
  }

  return decs;
}

// ─── Hover provider with span info ─────────────────────────────────────

monaco.languages.registerHoverProvider("text", {
  provideHover(_model, position) {
    if (_model !== wasmHexModel || !lastWasmData) return null;
    const offset = posToByteOffset(position.lineNumber, position.column);
    if (offset === null) return null;

    const parts: string[] = [];

    // Span-level info (most specific)
    const span = findSpanAt(offset);
    if (span) {
      const label = span.value ? `**${span.label}** = ${span.value}` : `**${span.label}**`;
      parts.push(label);
    }

    // Section context
    const section = findSectionAt(offset);
    if (offset < 8) {
      parts.push("HEADER — Wasm magic + version");
    } else if (section) {
      const sLabel = section.customName ? `${section.name}: ${section.customName}` : section.name;
      parts.push(`${sLabel.toUpperCase()} section — ${section.totalSize}b`);
    }

    // Function body context
    if (section && section.id === 10) {
      const func = findFuncBodyAt(offset);
      if (func) parts.push(`$${func.name} — ${func.fb.totalSize}b`);
    }

    parts.push(`\`offset 0x${offset.toString(16)}\` (byte ${offset})`);

    // Range covers the span's hex bytes on the current line (for tooltip anchor)
    let range: monaco.Range;
    if (span) {
      const lineByteStart = (position.lineNumber - 1) * 16;
      const bStart = Math.max(span.offset, lineByteStart) - lineByteStart;
      const bEnd = Math.min(span.offset + span.length, lineByteStart + 16) - lineByteStart;
      range = new monaco.Range(
        position.lineNumber,
        HEX_DATA_COL + bStart * 3 + 1,
        position.lineNumber,
        HEX_DATA_COL + (bEnd - 1) * 3 + 3,
      );
    } else {
      range = new monaco.Range(position.lineNumber, position.column, position.lineNumber, position.column + 2);
    }

    return { range, contents: parts.map((value) => ({ value })) };
  },
});

// ─── Generic editor event handlers (model-aware) ────────────────────────

function setupEditorHandlers(ed: monaco.editor.IStandaloneCodeEditor) {
  ed.onMouseMove((e) => {
    if (!e.target.position) {
      clearHexSpanHighlight();
      setHighlightTarget(null, "ts");
      return;
    }
    const model = ed.getModel();
    if (model === inputFile.model) {
      setHighlightTarget(resolveTsTarget(e.target.position.lineNumber), "ts");
    } else if (model === wasmHexModel) {
      const offset = posToByteOffset(e.target.position.lineNumber, e.target.position.column);
      if (offset === null) {
        clearHexSpanHighlight();
        setHighlightTarget(null, "hex");
        return;
      }
      applyHexSpanHighlight(offset, ed);
      setHighlightTarget(resolveHexTarget(offset), "hex");
    } else if (model === watFile.model) {
      setHighlightTarget(resolveWatTarget(e.target.position.lineNumber), "wat");
    }
  });

  ed.onMouseLeave(() => {
    clearHexSpanHighlight();
    setHighlightTarget(null, "ts");
  });

  ed.onMouseDown((e) => {
    if (!e.target.position) return;
    const model = ed.getModel();
    if (model === inputFile.model) {
      if (e.event.metaKey || e.event.ctrlKey) {
        const specifier = getImportSpecifierAtPosition(model, e.target.position);
        if (specifier) {
          openLocalImportedSource(specifier);
          return;
        }
      }
      handleHighlightClick(resolveTsTarget(e.target.position.lineNumber), "ts");
    } else if (model === wasmHexModel) {
      const offset = posToByteOffset(e.target.position.lineNumber, e.target.position.column);
      if (offset === null) return;
      handleHighlightClick(resolveHexTarget(offset), "hex");
    } else if (model === watFile.model) {
      handleHighlightClick(resolveWatTarget(e.target.position.lineNumber), "wat");
    }
  });

  ed.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter, () => void compileOnly());
}

// ─── Compile / Run ──────────────────────────────────────────────────────
let lastResult: CompileResult | null = null;
let hasCompiledOnce = false;

/** The options that say what the program is, unlike those that say how the playground runs it. */
async function programOptions(): Promise<SizeRequest["options"]> {
  const { target } = selectedBackend();
  const webgpu =
    isPythonFile(program.entry) &&
    !sceneFor(program.entry) &&
    target !== "linear" &&
    (await graphicsDevice()) !== undefined;
  return { target, ...(webgpu && { webgpu }) };
}

function showOptimizedSize(note: string, gzipBytes?: number | null): void {
  treemap.showOptimizedNote(note);
  fileMap.get("output/example.wasm")!.optimizedGzipSize = gzipBytes ?? undefined;
}

function forgetOptimizedSize(): void {
  stopMeasuring();
  showOptimizedSize("");
}

/** (#10217) The build that runs here is made quickly, so its size says little about what `js2wasm` writes. */
function measureOptimizedSize(request: SizeRequest): void {
  showOptimizedSize("Optimized: measuring…");
  const onSize = (size: SizeMessage): void => {
    if (!size) return showOptimizedSize("Optimized: not available");
    const compressed = size.gzipBytes === null ? "" : ` (${formatSize(size.gzipBytes)} gzip)`;
    showOptimizedSize(`Optimized: ${formatSize(size.bytes)}${compressed}`, size.gzipBytes);
    updateTabSizes();
  };
  measureOptimizedBuild({ program: request, onSize });
}

let preview: ScenePreview | undefined;

function showFailure(message: string): void {
  errorsPre.textContent = message;
  if (preview) preview.notice(message);
  else showOutputPanel("errors");
}

function clearGeneratedFiles(): void {
  for (const file of files) {
    if (file.folder !== "output") continue;
    file.model.setValue("");
    file.compiled = false;
    file.binarySize = undefined;
    file.binaryData = undefined;
  }
  lastWasmData = null;
  lastWasmSpans = [];
}

/** Only a build that still belongs to the editor can be run or publish diagnostics. */
async function compileOnly() {
  const isCurrent = edits.begin();
  forgetOptimizedSize();
  errorsPre.textContent = "";
  lastResult = null;
  benchBtn.disabled = downloadWasmBtn.disabled = true;
  if (!preview) {
    endRun();
    consolePre.textContent = "";
    previewPanel.replaceChildren();
  }
  if (isNodeProgram(program.entry)) {
    clearGeneratedFiles();
    await runStored(isCurrent);
    return;
  }
  const t0 = performance.now();
  timingSpan.textContent = "Building…";
  try {
    const { entry } = program;
    const sources = program.sources();
    const scene = sceneFor(entry);
    const input = scene ? sceneSource(sources, entry) : { sources, entry, kept: [] };
    const options = await programOptions();
    if (!isCurrent()) return;
    const request = { sources: input.sources, entry: input.entry, options };
    const result = await builder.build(request);
    if (!result || !isCurrent()) return;
    await program.updatePythonTypes(sources, isCurrent);
    if (!isCurrent()) return;
    program.showErrors(result.errors);
    lastResult = result;
    publishBuild(result, request, performance.now() - t0);
    if (!result.success) return;
    return { isCurrent, scene, kept: input.kept };
  } catch (error) {
    if (!isCurrent()) return;
    clearGeneratedFiles();
    lastResult = null;
    updateTabSizes();
    runBtn.disabled = false;
    timingSpan.textContent = "Build failed";
    showFailure(String(error));
  }
}

function publishBuild(result: CompileResult, request: SizeRequest, compileTime: number): void {
  if (result.success) publishArtifacts(result, request);
  else clearGeneratedFiles();
  errorsPre.textContent = result.errors.map((error) => program.errorText(error)).join("\n");

  timingSpan.textContent = `${compileTime.toFixed(1)}ms${result.success ? "" : " (failed)"}`;
  runBtn.disabled = false;
  benchBtn.disabled = !result.success;
  downloadWasmBtn.disabled = !result.success;
  if (!result.success) showFailure(errorsPre.textContent);
  else showOutputPanel("preview");
  updateTabSizes();
  syncT262FailureAnnotations();
}

function publishArtifacts(result: CompileResult, request: SizeRequest): void {
  if (result.binary && result.binary.length > 0) {
    treemap.loadBinary(result.binary);
  }

  // Populate output models
  watFile.model.setValue(result.wat);
  if (result.binary && result.binary.length > 0) {
    const bin = result.binary as Uint8Array;
    // Parse wasm first to build line labels
    const wasmData = parseWasm(bin.buffer as ArrayBuffer);
    lastWasmData = wasmData;
    lastWasmSpans = parseWasmSpans(bin.buffer as ArrayBuffer);
    const totalLines = Math.ceil(bin.length / 16);
    const lineLabels = buildHexLineLabels(wasmData, totalLines);

    const lines: string[] = [];
    for (let i = 0; i < bin.length; i += 16) {
      const lineIdx = i / 16;
      const slice = bin.subarray(i, Math.min(i + 16, bin.length));
      const hex = Array.from(slice, (b) => b.toString(16).padStart(2, "0")).join(" ");
      const ascii = Array.from(slice, (b) => (b >= 32 && b < 127 ? String.fromCharCode(b) : ".")).join("");
      const label = lineLabels[lineIdx];
      lines.push(`${i.toString(16).padStart(8, "0")}  ${hex.padEnd(47)}  ${ascii.padEnd(16)}  ${label}`);
    }
    const wasmFile = fileMap.get("output/example.wasm")!;
    wasmFile.model.setValue(lines.join("\n"));
    wasmFile.binarySize = bin.length;
    wasmFile.binaryData = new Uint8Array(bin);
    annotateHexEditor(bin, wasmData, lineLabels);
  }
  fileMap.get("output/example.js")!.model.setValue(generateModularOutput(result, request));
  updateAstPanel();

  // Mark output files as compiled
  for (const f of files) {
    if (f.folder === "output") f.compiled = true;
  }

  if (!hasCompiledOnce) {
    hasCompiledOnce = true;
    if (!mobileLayoutMedia.matches) openFileTab(watFile.path);
  }
  // This loads a second compiler and Binaryen, 8 MB compressed: too much for a phone.
  if (!mobileLayoutMedia.matches) measureOptimizedSize(request);
}

/** What ends the current run: its program's timers, the reading of its output, and the cycle through its demos. */
let runCleanups: (() => void)[] = [];

/** Ends the current run and starts the list of the next one. A run whose list is no longer the current one is over. */
function endRun(): (() => void)[] {
  preview?.stop();
  preview = undefined;
  runCleanups.forEach((cleanup) => cleanup());
  return (runCleanups = []);
}

/**
 * Instantiate a standalone program with the playground's explicit capabilities
 * (#8059): `page` stands in for `document.body`, plus the browser's clocks and
 * timers. The embedder refuses any other import.
 */
async function instantiateInPlayground(
  result: CompileResult,
  page: HTMLElement,
  onStdout: (line: string) => void,
  binary: Uint8Array = result.binary,
  signal?: AbortSignal,
): Promise<StandaloneInstance> {
  const device = await deviceFor(result);
  return instantiateStandalone(result, { page, dateNow: () => Date.now(), device, signal, onStdout }, binary);
}

/** A program for Node has its module already. */
async function runStored(isCurrent: () => boolean): Promise<void> {
  let text: string;
  let panel = "console";
  lastResult = null;
  runBtn.disabled = true;
  try {
    text = await runNodeProgram(program.entry, program.sources());
  } catch (error) {
    text = (error as Error).message;
    panel = "errors";
  }
  if (!isCurrent()) return;
  timingSpan.textContent = "";
  runBtn.disabled = false;
  (panel === "errors" ? errorsPre : consolePre).textContent = text;
  showOutputPanel(panel);
}

type BuiltProgram = NonNullable<Awaited<ReturnType<typeof compileOnly>>>;

async function runOnly({ isCurrent, scene, kept }: BuiltProgram) {
  if (!isCurrent() || !lastResult?.success) return;
  const result = lastResult;
  if (scene) {
    if (mobileBottomCollapsed) toggleMobileBottomPanel();
    showOutputPanel("preview");
    const print = (text: string) => {
      if (text) consolePre.textContent = (consolePre.textContent + text).slice(-2000);
    };
    try {
      preview ??= new ScenePreview(previewPanel, scene, print, showFailure);
      const started = await preview.show(result.binary, kept, isCurrent);
      if (started && isCurrent()) {
        preview.notice("");
        consolePre.textContent = "";
        print(started.output);
      }
    } catch (error) {
      if (isCurrent()) showFailure(String(error));
    }
    return;
  }
  const cleanups = endRun();
  const isOver = (): boolean => runCleanups !== cleanups;

  consolePre.textContent = "";
  errorsPre.textContent = "";
  previewPanel.innerHTML = "";

  // Use compile-time metadata to determine execution intent (#907)
  const hasMain = result.hasMain === true;
  const hasTopLevel = result.hasTopLevelStatements === true;

  if (!hasMain && !hasTopLevel) {
    consolePre.textContent = "Nothing to run: no exported main() and no top-level statements.";
    showOutputPanel("console");
    return;
  }

  const usesPage = (result.capabilityRequirements ?? []).some(({ id }) => id === "page");
  const waiting = new AbortController();
  cleanups.push(() => waiting.abort());
  const compileNote = timingSpan.textContent!.replace(/ · .*/, "");
  const lines: string[] = [];
  const log = (line: string): void => {
    if (isOver()) return;
    lines.push(line);
    consolePre.textContent = lines.join("\n");
  };

  try {
    // This runs the top-level code too (#907).
    if (usesDevice(result)) showOutputPanel("console"); // It prints while it runs.
    const start = performance.now();
    const { binary } = result;
    const instance = await instantiateInPlayground(result, previewPanel as HTMLElement, log, binary, waiting.signal);
    if (isOver()) return instance.stop();
    const wasmExports = instance.exports;
    if (isPythonFile(program.entry)) {
      timingSpan.textContent = `${compileNote} · ${runNote(result, performance.now() - start)}`;
    }
    showOutputPanel(usesPage && hasMain ? "preview" : "console");
    cleanups.push(instance.stop);

    if (hasMain) {
      const answer = await mainAnswer(instance);
      if (answer !== undefined) log(answer);
    } else if (lines.length === 0) {
      log("The program ran and printed nothing.");
    }

    // Auto-cycle demos if nextDemo is exported
    if (typeof wasmExports.nextDemo === "function" && !isOver()) {
      const nd = wasmExports.nextDemo as () => void;
      const autoCycleTimer = setInterval(() => nd(), 8000);
      cleanups.push(() => clearInterval(autoCycleTimer));
    }
  } catch (e) {
    if (isOver()) return;
    errorsPre.textContent = `Runtime: ${e}`;
    showOutputPanel("errors");
  }
}

async function compileAndRun() {
  runOnEdit = true;
  const built = await compileOnly();
  if (built) await runOnly(built);
}

function downloadWasm() {
  if (!lastResult?.binary?.length) return;
  const blob = new Blob([lastResult.binary as BlobPart], {
    type: "application/wasm",
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "output.wasm";
  a.click();
  URL.revokeObjectURL(url);
}

// ─── Benchmark ───────────────────────────────────────────────────────────

async function runBenchmark(): Promise<void> {
  await compareWithJavaScript().finally(resumeMeasuring);
}

async function compareWithJavaScript(): Promise<void> {
  // If current source has no bench_* exports, load benchmarks example
  if (!program.model(program.entry).getValue().includes("bench_")) {
    await openExample(benchmarkExample("examples/benchmarks.ts"));
    lastResult = null;
  }
  if (!lastResult?.success) {
    await compileOnly();
    if (!lastResult?.success) return;
  }
  pauseMeasuring();

  consolePre.textContent = "";
  showOutputPanel("console");
  benchBtn.disabled = true;

  const log = (s: string) => {
    consolePre.textContent += s + "\n";
  };
  const yield_ = () => new Promise<void>((r) => setTimeout(r, 0));

  // ── WASM setup ──
  log("Setting up WASM…");
  await yield_();

  log("Optimizing WASM with Binaryen…");
  const compiled = lastResult;
  const { target } = selectedBackend();
  const { binary, optimized, warning } = await optimizeInWorker({ binary: compiled.binary, target });
  const optimizationStatus = optimized
    ? "Binaryen optimization applied."
    : `Binaryen optimization skipped. ${warning ?? ""}`.trimEnd();
  log(optimizationStatus);

  // The Wasm side renders nothing: a detached element is its page.
  const instance = await instantiateInPlayground(compiled, document.createElement("div"), () => {}, binary);
  const wasmExports = instance.exports as Record<string, Function>;

  // Discover bench_* exports
  const benchNames = Object.keys(wasmExports)
    .filter((k) => k.startsWith("bench_") && typeof wasmExports[k] === "function")
    .sort();

  if (benchNames.length === 0) {
    log("No bench_* functions found in WASM exports.");
    benchBtn.disabled = false;
    return;
  }

  // ── JS setup: transpile once ──
  log("Transpiling TS → JS…");
  await yield_();

  // Ensure a preview-panel element exists for DOM benchmarks (JS side)
  let tempPreview: HTMLElement | null = null;
  if (!document.getElementById("preview-panel")) {
    tempPreview = document.createElement("div");
    tempPreview.id = "preview-panel";
    tempPreview.style.cssText = "position:fixed;top:-9999px;left:-9999px;width:1px;height:1px;overflow:hidden";
    document.body.appendChild(tempPreview);
  }

  let jsFuncs: Record<string, Function>;
  let disposeJsModule = () => {};
  try {
    ({ funcs: jsFuncs, dispose: disposeJsModule } = await loadBenchmarkJsFunctions(benchNames));
  } catch (e) {
    log(`Failed to create JS functions: ${e}`);
    tempPreview?.remove();
    disposeJsModule();
    benchBtn.disabled = false;
    return;
  }

  // ── Calibrate + measure each test ──
  const TARGET_MS = 1000; // run each side for ~1s

  function calibrate(fn: Function): number {
    let iters = 0;
    const t0 = performance.now();
    while (performance.now() - t0 < 100) {
      fn();
      iters++;
    }
    return Math.max(10, Math.ceil((iters / 100) * TARGET_MS));
  }

  function timeIt(fn: Function, iters: number): number {
    const t0 = performance.now();
    for (let i = 0; i < iters; i++) fn();
    return performance.now() - t0;
  }

  function fmtTime(us: number): string {
    if (us >= 1000) return (us / 1000).toFixed(1).padStart(8) + " ms";
    return us.toFixed(1).padStart(8) + " µs";
  }

  type BenchResult = {
    name: string;
    iters: number;
    wasmUs: number;
    jsUs: number;
  };
  const results: BenchResult[] = [];

  log(`Running ${benchNames.length} tests (~1s each side)…\n`);

  for (const name of benchNames) {
    const wasmFn = wasmExports[name];
    const jsFn = jsFuncs[name];
    if (!jsFn) {
      log(`  ${name}: JS function not found, skipping`);
      continue;
    }

    consolePre.textContent = consolePre.textContent.replace(/  \w+…\n?$/, "");
    log(`  ${name}…`);
    await yield_();

    try {
      // Warmup both sides
      for (let i = 0; i < 50; i++) {
        wasmFn();
        jsFn();
      }

      // Calibrate on WASM (usually faster → safe iteration count for JS)
      const iters = calibrate(wasmFn);

      const wasmMs = timeIt(wasmFn, iters);
      const jsMs = timeIt(jsFn, iters);

      results.push({
        name: name.replace("bench_", ""),
        iters,
        wasmUs: (wasmMs / iters) * 1000,
        jsUs: (jsMs / iters) * 1000,
      });
    } catch (e) {
      log(`  ${name}: ERROR — ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  tempPreview?.remove();
  disposeJsModule();

  for (const r of results) {
    const bench = benchmarkExamples.find((example) => example.benchmarkFunction === `bench_${r.name}`);
    if (!bench) continue;
    const snapshot = {
      path: bench.path,
      wasmUs: r.wasmUs,
      jsUs: r.jsUs,
    };
    benchmarkSidebarResults.set(bench.path, {
      wasmUs: r.wasmUs,
      jsUs: r.jsUs,
      deltaPct: (r.jsUs / r.wasmUs - 1) * 100,
    });
    void saveBrowserBenchmarkSidebarResult(snapshot);
  }
  if (t262Loaded) {
    t262Render();
  }

  // ── Format results table ──
  const nameW = Math.max(10, ...results.map((r) => r.name.length));

  const lines: string[] = [
    optimizationStatus,
    "",
    "Benchmark" + " ".repeat(nameW - 9 + 2) + "  WASM          JS        Ratio     n",
    "\u2500".repeat(nameW + 52),
  ];

  for (const r of results) {
    const pad = " ".repeat(nameW - r.name.length);
    const wStr = fmtTime(r.wasmUs);
    const jStr = fmtTime(r.jsUs);
    const ratio = r.jsUs / r.wasmUs;
    let tag: string;
    if (ratio > 1.05) tag = ("WASM " + ratio.toFixed(2) + "\u00d7").padEnd(10);
    else if (ratio < 0.95) tag = ("JS " + (1 / ratio).toFixed(2) + "\u00d7").padEnd(10);
    else tag = "\u2248 tied".padEnd(10);
    lines.push(`  ${r.name}${pad}${wStr}  ${jStr}    ${tag} ${r.iters.toLocaleString()}`);
  }

  consolePre.textContent = lines.join("\n") + "\n";
  benchBtn.disabled = false;
}

// ─── Event listeners ────────────────────────────────────────────────────
runBtn.addEventListener("click", () => {
  void compileAndRun();
});
runBtn.addEventListener("mousedown", (event) => {
  event.stopPropagation();
});
runBtn.addEventListener("click", (event) => {
  event.stopPropagation();
});
benchBtn.addEventListener("click", runBenchmark);
downloadWasmBtn.addEventListener("click", downloadWasm);
renderBackendSwitch(document.getElementById("backend-switch")!, () => void compileAndRun());
document.addEventListener("keydown", (event) => {
  if ((event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === "b") {
    event.preventDefault();
    toggleSidebar();
    return;
  }
  if ((event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === "j") {
    event.preventDefault();
    toggleMobileBottomPanel();
  }
});

panelSidebarToggleBtn?.addEventListener("click", (event) => {
  event.stopPropagation();
  toggleSidebar();
});

panelBottomToggleBtn?.addEventListener("click", (event) => {
  event.stopPropagation();
  toggleMobileBottomPanel();
});

mobileSidebarCloseBtn?.addEventListener("click", (event) => {
  event.stopPropagation();
  closeMobileSidebar();
  syncSidebarToggleButton();
});

mobileSidebarOverlayEl?.addEventListener("click", (event) => {
  if (event.target === mobileSidebarOverlayEl) {
    closeMobileSidebar();
    syncSidebarToggleButton();
  }
});

mobileLayoutMedia.addEventListener("change", (event) => {
  if (!event.matches) {
    closeMobileSidebar();
    mobileBottomCollapsed = false;
  }
  loadResponsiveLayout();
  revealSourceTab();
  mountPanelTabControls();
  syncMobileSidebar();
  syncMobileBottomPanel();
  syncSidebarToggleButton();
  syncPrimaryActionsPlacement();
  syncResponsiveEditorOptions();
});

// ?example=python/primes.py opens one of the examples (#9877).
// #1327 — Deep-link support: ?t262=<path>&error=<encoded-message>
// Loads a test262 file by URL path (e.g. ?t262=test/built-ins/Array/from/iter-cstm-ctor.js
// or ?t262=built-ins/Array/from/iter-cstm-ctor.js) into the input editor and
// shows the error message (if any) in a banner. Falls through silently if the
// file can't be fetched — the test262 corpus is large and only files referenced
// by the JSONL baseline are bundled into the GitHub Pages artifact.
//
// #code=<text>&file=<name> opens a program of one file (#10042). Only links on this site start it: anybody can write one.
async function loadDeepLinkFromUrl(): Promise<boolean> {
  const linked = linkedProgram(location.hash);
  if (linked) {
    const files = Object.entries(linked).map(([name, text]) => [`input/${name}`, text] as const);
    openProgram(Object.fromEntries(files), files[0]![0]);
    return !document.referrer || new URL(document.referrer).origin !== location.origin;
  }
  const params = new URLSearchParams(location.search);
  if (params.get("npm")) {
    if (mobileLayoutMedia.matches) {
      mobileSidebarOpen = true;
      syncMobileSidebar();
    }
    return false;
  }
  const examplePath = params.get("example");
  if (examplePath) {
    const example = EXAMPLE_GROUPS.flatMap(({ examples }) => examples).find(
      ({ entry }) => exampleName(entry) === examplePath,
    );
    if (example) await openExample(example);
    else showT262DeepLinkBanner(`There is no example ${examplePath}`, "warn");
    return false;
  }
  const t262Path = params.get("t262");
  if (!t262Path) return false;
  const errorParam = params.get("error");

  try {
    const source = await t262LoadFile(t262Path);
    if (!source) {
      showT262DeepLinkBanner(`Could not load test262 file: ${t262Path}`, "warn");
      return false;
    }
    const virtualPath = t262Path.startsWith("test/") ? t262Path : `test/${t262Path}`;
    setInputSourceModel(virtualPath, source);
    revealSourceTab();
  } catch {
    showT262DeepLinkBanner(`Failed to fetch test262 file: ${t262Path}`, "warn");
    return false;
  }

  if (errorParam) {
    // Show error as an overlay banner below the editor — inline decoration
    // would require knowing the line number, which the JSONL `error` field
    // doesn't always include in a parseable form.
    showT262DeepLinkBanner(`Reported error: ${errorParam}`, "fail");
  }
  return true;
}

function showT262DeepLinkBanner(message: string, tone: "fail" | "warn" | "pass"): void {
  const existing = document.getElementById("t262-deep-link-banner");
  if (existing) existing.remove();
  const banner = document.createElement("div");
  banner.id = "t262-deep-link-banner";
  banner.setAttribute("role", "status");
  banner.style.cssText = [
    "position:fixed",
    "top:54px",
    "right:16px",
    "max-width:520px",
    "z-index:100",
    "padding:10px 14px",
    "border-radius:0",
    "border:1px solid",
    `border-color:${tone === "fail" ? "rgba(248,113,113,0.5)" : tone === "pass" ? "rgba(74,222,128,0.5)" : "rgba(250,204,21,0.5)"}`,
    `background:${tone === "fail" ? "rgba(248,113,113,0.12)" : tone === "pass" ? "rgba(74,222,128,0.12)" : "rgba(250,204,21,0.12)"}`,
    `color:${tone === "fail" ? "#fca5a5" : tone === "pass" ? "#86efac" : "#fde68a"}`,
    "font-family:ui-monospace, SFMono-Regular, Menlo, monospace",
    "font-size:12px",
    "line-height:1.5",
    "white-space:pre-wrap",
    "box-shadow:0 8px 22px rgba(0,0,0,0.3)",
  ].join(";");
  const closeBtn = document.createElement("button");
  closeBtn.textContent = "×";
  closeBtn.style.cssText = [
    "float:right",
    "margin-left:12px",
    "background:transparent",
    "border:none",
    "color:inherit",
    "font-size:16px",
    "line-height:1",
    "cursor:pointer",
    "padding:0",
  ].join(";");
  closeBtn.addEventListener("click", () => banner.remove());
  banner.appendChild(closeBtn);
  const text = document.createElement("span");
  text.textContent = message;
  banner.appendChild(text);
  document.body.appendChild(banner);
}

// Auto-compile and run on page load (or load test262 deep-link first).
(async () => {
  runOnEdit = !(await loadDeepLinkFromUrl());
  const built = await compileOnly();
  if (built && runOnEdit) requestAnimationFrame(() => void runOnly(built));
})();
