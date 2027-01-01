// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// Part of a program, see compile.js. The four texts TypeScript keeps in tests/baselines/reference for each case:
// errors, output, types, symbols. After src/harness/harnessIO.ts (Apache-2.0).
function errorBaseline(inputFiles, diagnostics, pretty) {
  diagnostics = toSorted(diagnostics, compareDiagnostics);
  let out = "";
  let first = true;
  const newLine = () => {
    if (first) {
      first = false;
      return "";
    }
    return NL;
  };
  const formatHost = {
    getCurrentDirectory: () => "",
    getNewLine: () => NL,
    getCanonicalFileName: createGetCanonicalFileName(true),
  };
  const errorText = (error) => {
    const lines = stripPrefixes(flattenDiagnosticMessageText(error.messageText, NL))
      .split("\n")
      .map((s) => (s.length > 0 && s.charAt(s.length - 1) === "\r" ? s.substr(0, s.length - 1) : s))
      .filter((s) => s.length > 0)
      .map((s) => "!!! " + diagnosticCategoryName(error) + " TS" + error.code + ": " + s);
    if (error.relatedInformation)
      for (const info of error.relatedInformation) {
        let location = info.file ? " " + formatLocation(info.file, info.start, formatHost, identity) : "";
        location = stripPrefixes(location);
        if (location && isLibName(info.file.fileName))
          location = location.replace(/(lib.*\.d\.ts):\d+:\d+/i, "$1:--:--");
        lines.push(`!!! related TS${info.code}${location}: ${flattenDiagnosticMessageText(info.messageText, NL)}`);
      }
    lines.forEach((e) => (out += newLine() + e));
  };
  const top = stripPrefixes(
    (pretty ? formatDiagnosticsWithColorAndContext : formatDiagnostics)(diagnostics, formatHost),
  ).replace(/^(lib.*\.d\.ts)\(\d+,\d+\)/gim, "$1(--,--)");
  let all = top + NL + NL;
  diagnostics.filter((e) => !e.file).forEach(errorText);
  for (const input of inputFiles.filter((f) => f.content !== undefined)) {
    const errors = diagnostics.filter(
      (e) => !!e.file && comparePaths(stripPrefixes(e.file.fileName), stripPrefixes(input.unitName), "", true) === 0,
    );
    out += newLine() + "==== " + stripPrefixes(input.unitName) + " (" + errors.length + " errors) ====";
    const starts = computeLineStarts(input.content);
    let lines = input.content.split("\n");
    if (lines.length === 1) lines = lines[0].split("\r");
    lines.forEach((line, index) => {
      if (line.length > 0 && line.charAt(line.length - 1) === "\r") line = line.substr(0, line.length - 1);
      const start = starts[index];
      const next = index === lines.length - 1 ? input.content.length : starts[index + 1];
      out += newLine() + "    " + line;
      errors.forEach((err) => {
        const end = textSpanEnd(err);
        if (end >= start && (err.start < next || index === lines.length - 1)) {
          const relative = err.start - start;
          const len = end - err.start - Math.max(0, start - err.start);
          const squiggle = Math.max(0, relative);
          out +=
            newLine() +
            "    " +
            line.substr(0, squiggle).replace(/\S/g, " ") +
            new Array(Math.min(len, line.length - squiggle) + 1).join("~");
          if (index === lines.length - 1 || next > end) errorText(err);
        }
      });
    });
  }
  all += out;
  if (pretty)
    all += stripPrefixes(
      getErrorSummaryText(getErrorCountForSummary(diagnostics), getFilesInErrorForSummary(diagnostics), NL, {
        getCurrentDirectory: () => "",
      }),
    );
  return all;
}

function declarationResult(inputFiles, otherFiles, result, settings) {
  const { options, diagnostics, dts, program } = result;
  if (!(options.declaration && diagnostics.length === 0 && dts.size > 0)) return undefined;
  const declInputs = [],
    declOthers = [];
  const known = (name) => declInputs.concat(declOthers).some((u) => u.unitName === name);
  const codeFile = (fileName) => {
    const source = program.getSourceFile(fileName);
    if (!source) throw new Error("Program has no source file with name '" + fileName + "'");
    let name;
    if (options.outFile) name = options.outFile;
    else if (options.outDir)
      name = combinePaths(
        options.outDir,
        getNormalizedAbsolutePath(source.fileName, settings.currentDirectory || SRC).replace(
          program.getCommonSourceDirectory(),
          "",
        ),
      );
    else name = source.fileName;
    const file = removeFileExtension(name) + getDeclarationEmitExtensionForPath(name);
    return dts.has(file) ? { file, text: dts.get(file) } : undefined;
  };
  const add = (file, into) => {
    if (isDeclarationFileName(file.unitName) || fileExtensionIs(file.unitName, ".json")) into.push(file);
    else if (declOrTs(file.unitName) || (isJsPath(file.unitName) && getAllowJSCompilerOption(options))) {
      const found = codeFile(file.unitName);
      if (found && !known(found.file))
        into.push({ unitName: found.file, content: found.text.replace(/^\u00EF\u00BB\u00BF|^\uFEFF/, "") });
    }
  };
  inputFiles.forEach((f) => add(f, declInputs));
  otherFiles.forEach((f) => add(f, declOthers));
  return {
    files: declInputs.concat(declOthers),
    result: compileTest(declInputs, declOthers, settings, options, settings.currentDirectory),
  };
}

function jsBaseline(header, result, configFiles, inputs, others, settings) {
  const { options, diagnostics, js, dts } = result;
  const fileOutput = (file, text) =>
    "//// [" + (settings.fullEmitPaths ? stripPrefixes(file) : getBaseFileName(file)) + "]\r\n" + stripPrefixes(text);
  let ts = "//// [" + header + "] ////\r\n\r\n";
  const sources = others.concat(inputs);
  for (let i = 0; i < sources.length; i++)
    ts +=
      "//// [" +
      getBaseFileName(sources[i].unitName) +
      "]\r\n" +
      sources[i].content +
      (i < sources.length - 1 ? NL : "");
  let code = "";
  for (const [file, text] of js) {
    if (code.length && code.charCodeAt(code.length - 1) !== 10) code += NL;
    if (!diagnostics.length && !file.endsWith(".json")) {
      const parsed = createSourceFile(
        file,
        text,
        getEmitScriptTarget(options),
        false,
        file.endsWith("x") ? ScriptKind.JSX : ScriptKind.JS,
      );
      if (length(parsed.parseDiagnostics)) {
        code += errorBaseline([{ unitName: file, content: text }], parsed.parseDiagnostics);
        continue;
      }
    }
    code += fileOutput(file, text);
  }
  if (dts.size > 0) {
    code += "\r\n\r\n";
    for (const [file, text] of dts) code += fileOutput(file, text);
  }
  const decl = declarationResult(inputs, others, result, settings);
  if (decl && decl.result.diagnostics.length)
    code +=
      "\r\n\r\n//// [DtsFileErrors]\r\n\r\n\r\n" +
      errorBaseline(configFiles.concat(decl.files), decl.result.diagnostics);
  else if (!options.noCheck && !options.noEmit) {
    const unchecked = result.repeat({ noCheck: "true" });
    for (const [a, b] of [
      [unchecked.dts, dts],
      [unchecked.js, js],
    ])
      for (const [file, text] of a) {
        if (!b.has(file))
          code +=
            `\r\n\r\n!!!! File ${stripPrefixes(file)} missing from original emit, but present in noCheck emit\r\n` +
            fileOutput(file, text);
        else if (b.get(file) !== text)
          code += `\r\n\r\n!!!! File ${stripPrefixes(file)} differs from original emit in noCheck emit\r\n`;
      }
  }
  return code.length > 0 ? ts + "\r\n\r\n" + code : "";
}

function human(n) {
  if (n < 10) return 0;
  const base = Math.pow(10, Math.floor(Math.log10(n)));
  return [1, 2.5, 5, 10].reduce((p, c) => (Math.abs(c * base - n) < Math.abs(p * base - n) ? c : p)) * base;
}
const grouped = (n) => String(n).replace(/\B(?=(\d{3})+$)/g, ",");
function walkBaseline(header, program, files, symbols, walker) {
  const stats = () => {
    const c = program.getTypeChecker(),
      r = c.getRelationCacheSizes();
    return [
      r.strictSubtype,
      r.subtype,
      r.identity,
      r.assignable,
      c.getTypeCount(),
      c.getInstantiationCount(),
      c.getSymbolCount(),
    ];
  };
  const before = stats();
  let result = "";
  for (const { unitName, content } of files) {
    let text = "=== " + unitName + " ===\r\n";
    const code = flatMap(content.split(/\r?\n/), (e) => e.split(/[\r\u2028\u2029]/));
    const blank = (i) => i < code.length && (code[i].match(/^\s*[{|}]\s*$/) || code[i].trim() === "");
    let last;
    for (const r of symbols ? walker.getSymbols(unitName) : walker.getTypes(unitName)) {
      if (last === undefined) text += code.slice(0, r.line + 1).join(NL) + NL;
      else if (r.line !== last) {
        if (!blank(last + 1)) text += NL;
        text += code.slice(last + 1, r.line + 1).join(NL) + NL;
      }
      last = r.line;
      const line = r.sourceText.replace(/\r?\n/g, "");
      text += ">" + line + " : " + (symbols ? r.symbol : r.type) + NL;
      if (r.underline) text += ">" + " ".repeat(line.length) + " : " + r.underline + NL;
    }
    last ??= -1;
    if (last + 1 < code.length) {
      if (!blank(last + 1)) text += NL;
      text += code.slice(last + 1).join(NL);
    }
    result += stripPrefixes(text + NL);
  }
  const perf = [];
  if (!symbols) {
    const after = stats();
    const limits = [
      ["Strict subtype cache", 1000],
      ["Subtype cache", 1000],
      ["Identity cache", 1000],
      ["Assignability cache", 1000],
      ["Type Count", 1000],
      ["Instantiation count", 1500],
      ["Symbol count", 45000],
    ];
    if (limits.some(([, limit], i) => after[i] >= limit)) {
      perf.push("=== Performance Stats ===");
      limits.forEach(([name, limit], i) => {
        if (after[i] < limit) return;
        const a = grouped(human(before[i])),
          b = grouped(human(after[i]));
        perf.push(a === b ? `${name}: ${a}` : `${name}: ${a} -> ${b}`);
      });
      perf.push("", "");
    }
  }
  return result ? `//// [${header}] ////\r\n\r\n${perf.join("\n")}${result}` : "";
}
