// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// Part of a program: `program.mjs` puts it behind TypeScript's own compiled text, whose functions it calls by name.
// After TypeScript's src/harness/harnessIO.ts and src/harness/compilerImpl.ts (Apache-2.0), with maps for the files.
const __base = new Map();
const SRC = "/.src";
const cloneCompilerOptions = (options) => {
  const result = clone(options);
  setConfigFileInOptions(result, options && options.configFile);
  return result;
};
const dirKey = (d) => (d === "/" ? d : removeTrailingDirectorySeparator(d));
const NL = "\r\n";
const stripPrefixes = (text, keep) =>
  text === undefined
    ? undefined
    : text.replace(/(?:(file:\/{3})|\/)\.(?:ts|lib|src)\//g, (_, scheme) => scheme || (keep ? "/" : ""));
const declOrTs = (p) => fileExtensionIsOneOf(p, [".ts", ".tsx", ".mts", ".cts"]);
const isJsPath = (p) => fileExtensionIsOneOf(p, [".js", ".jsx", ".mjs", ".cjs"]);
const isLibName = (p) => {
  const n = getBaseFileName(normalizeSlashes(p));
  return n.startsWith("lib.") && n.endsWith(".d.ts");
};
const isConfig = (p) => {
  const n = getBaseFileName(p).toLowerCase();
  return n === "tsconfig.json" || n === "jsconfig.json";
};
const isConfigPath = (p) => /(?:^|[/\\])tsconfig(?:\..*)?\.json$/i.test(p);

const harnessOptions = [
  ["allowNonTsExtensions", "boolean"],
  ["useCaseSensitiveFileNames", "boolean"],
  ["baselineFile", "string"],
  ["includeBuiltFile", "string"],
  ["fileName", "string"],
  ["libFiles", "string"],
  ["noErrorTruncation", "boolean"],
  ["suppressOutputPathCheck", "boolean"],
  ["noImplicitReferences", "boolean"],
  ["currentDirectory", "string"],
  ["symlink", "string"],
  ["link", "string"],
  ["noTypesAndSymbols", "boolean"],
  ["fullEmitPaths", "boolean"],
  ["noCheck", "boolean"],
  ["reportDiagnostics", "boolean"],
  ["captureSuggestions", "boolean"],
].map(([name, type]) => ({ name, type }));
let optionsIndex;
function commandLineOption(name) {
  if (!optionsIndex) {
    optionsIndex = new Map();
    for (const option of harnessOptions.concat(optionDeclarations)) optionsIndex.set(option.name.toLowerCase(), option);
  }
  return optionsIndex.get(name.toLowerCase());
}
function harnessValue(option, value, errors) {
  switch (option.type) {
    case "boolean":
      return value.toLowerCase() === "true";
    case "string":
      return value;
    case "number":
      return parseInt(value, 10);
    case "list":
    case "listOrElement":
      return parseListTypeOption(option, value, errors);
    default:
      return parseCustomTypeOption(option, value, errors);
  }
}
function applySettings(settings, options) {
  for (const name in settings) {
    if (name === "typeScriptVersion") continue;
    const option = commandLineOption(name);
    if (!option) throw new Error(`Unknown compiler option '${name}'.`);
    const errors = [];
    options[option.name] = harnessValue(option, settings[name], errors);
    if (errors.length > 0) throw new Error(`Unknown value '${settings[name]}' for compiler option '${name}'.`);
  }
}
const optionRegex = /^\/{2}\s*@(\w+)\s*:\s*([^\r\n]*)/gm;
function extractSettings(content) {
  const opts = {};
  let match;
  while ((match = optionRegex.exec(content)) !== null) opts[match[1]] = match[2].trim();
  return opts;
}
function makeUnits(code, fileName, settings) {
  const units = [];
  let content,
    options = {},
    name;
  for (const line of code.replace(/\r\n?/g, "\n").split("\n")) {
    const meta = optionRegex.exec(line);
    if (meta) {
      optionRegex.lastIndex = 0;
      options[meta[1]] = meta[2].trim();
      if (meta[1].toLowerCase() !== "filename") continue;
      if (name) {
        units.push({ content, name, fileOptions: options });
        content = undefined;
        options = {};
        name = meta[2].trim();
      } else {
        name = meta[2].trim();
        if (content && skipTrivia(content, 0, false, false) !== content.length)
          throw new Error("Non-comment test content appears before the first '// @Filename' directive");
        content = "";
      }
    } else {
      if (content === undefined) content = "";
      else if (content !== "") content = content + "\n";
      content = content + line;
    }
  }
  if (!(units.length > 0 || name)) name = getBaseFileName(fileName);
  units.push({ content: content || "", name, fileOptions: options });
  const configHost = {
    useCaseSensitiveFileNames: false,
    readDirectory: (directory, extensions, excludes, includes, depth) =>
      matchFiles(
        directory,
        extensions,
        excludes,
        includes,
        false,
        "",
        depth,
        (dir) => {
          const files = [];
          const directories = new Set();
          for (const unit of units) {
            const full = getNormalizedAbsolutePath(unit.name, SRC);
            if (full.toLowerCase().startsWith(dir.toLowerCase())) {
              let path = full.substring(dir.length);
              if (path.startsWith("/")) path = path.substring(1);
              if (path.includes("/")) directories.add(path.substring(0, path.indexOf("/")));
              else files.push(path);
            }
          }
          return { files, directories: arrayFrom(directories) };
        },
        identity,
      ),
    fileExists: (f) => units.some((u) => u.name.toLowerCase() === f.toLowerCase()),
    readFile: (f) => forEach(units, (u) => (u.name.toLowerCase() === f.toLowerCase() ? u.content : undefined)),
  };
  let tsConfig, tsConfigUnit;
  for (let i = 0; i < units.length; i++) {
    const data = units[i];
    if (isConfig(data.name)) {
      const json = parseJsonText(data.name, data.content);
      const configFileName = getNormalizedAbsolutePath(data.name, SRC);
      tsConfig = parseJsonSourceFileConfigFileContent(
        json,
        configHost,
        getDirectoryPath(configFileName),
        undefined,
        configFileName,
      );
      tsConfigUnit = data;
      units.splice(i, 1);
      break;
    }
  }
  return { settings, units, tsConfig, tsConfigUnit };
}

const parsedLibs = new Map();
function makeHost(docs, cwd, options, caseSensitive) {
  const canon = (f) => (caseSensitive ? f : f.toLowerCase());
  const own = new Map();
  const names = new Map();
  const dirs = new Set(["/", SRC, "/.ts", "/.lib"].map(canon));
  const abs = (f) => getNormalizedAbsolutePath(f, cwd);
  const addDirs = (path) => {
    let d = getDirectoryPath(path);
    while (!dirs.has(canon(d))) {
      dirs.add(canon(d));
      names.set(canon(d), d);
      const up = getDirectoryPath(d);
      if (up === d) break;
      d = up;
    }
  };
  const put = (f, text) => {
    const path = abs(f);
    own.set(canon(path), text);
    names.set(canon(path), path);
    addDirs(path);
  };
  dirs.add(canon(cwd));
  addDirs(cwd + "/x");
  for (const doc of docs) put(doc.unitName, doc.content);
  const read = (f) => {
    const p = canon(abs(f));
    const t = own.get(p);
    return t !== undefined ? t : __base.get(p);
  };
  const newLine = getNewLineCharacter(options);
  const sources = new Map();
  const outputs = new Map();
  const list = (dir) => {
    const base = canon(dirKey(abs(dir)));
    const files = [],
      directories = [];
    const prefix = base === "/" ? "/" : base + "/";
    const add = (path, into) => {
      if (path !== base && path.startsWith(prefix) && !path.slice(prefix.length).includes("/")) {
        const n = names.get(path) || path;
        into.push(n.slice(n.lastIndexOf("/") + 1));
      }
    };
    for (const path of __base.keys()) add(path, files);
    for (const path of own.keys()) add(path, files);
    for (const path of dirs) add(path, directories);
    return { files: files.sort(), directories: directories.sort() };
  };
  return {
    outputs,
    cwd,
    getCurrentDirectory: () => cwd,
    useCaseSensitiveFileNames: () => caseSensitive,
    getNewLine: () => newLine,
    getCanonicalFileName: canon,
    fileExists: (f) => read(f) !== undefined,
    directoryExists: (f) => dirs.has(canon(dirKey(abs(f)))),
    getDirectories: (f) => list(f).directories,
    readDirectory: (path, extensions, exclude, include, depth) =>
      matchFiles(path, extensions, exclude, include, caseSensitive, cwd, depth, list, identity),
    readFile: (f) => {
      const t = read(f);
      return t !== undefined && t.charCodeAt(0) === 0xfeff ? t.slice(1) : t;
    },
    realpath: (f) => abs(f),
    trace: () => {},
    getDefaultLibLocation: () => "/.ts",
    getDefaultLibFileName: (o) => "/.ts/" + getDefaultLibFileName(o),
    writeFile: (f, content, bom) => {
      if (bom) content = "\u00EF\u00BB\u00BF" + content;
      put(f, content);
      outputs.set(f, content);
    },
    getSourceFile(f, versionOrOptions) {
      const key = canon(abs(f));
      const existing = sources.get(key);
      if (existing) return existing;
      const content = this.readFile(key);
      if (content === undefined) return undefined;
      const shared = !own.has(key);
      if (shared && parsedLibs.has(key)) {
        const file = parsedLibs.get(key);
        sources.set(key, file);
        return file;
      }
      const base = typeof versionOrOptions === "object" ? versionOrOptions : { languageVersion: versionOrOptions };
      const parsed = createSourceFile(
        f,
        content,
        { ...base, jsDocParsingMode: JSDocParsingMode.ParseForTypeErrors },
        true,
      );
      sources.set(key, parsed);
      if (shared) parsedLibs.set(key, parsed);
      return parsed;
    },
  };
}

function compileTest(inputFiles, otherFiles, settings, compilerOptions, currentDirectory) {
  const original = currentDirectory;
  const options = compilerOptions ? cloneCompilerOptions(compilerOptions) : { noResolve: false };
  options.newLine = options.newLine || NewLineKind.CarriageReturnLineFeed;
  options.noErrorTruncation = true;
  options.skipDefaultLibCheck = typeof options.skipDefaultLibCheck === "undefined" ? true : options.skipDefaultLibCheck;
  if (currentDirectory === undefined) currentDirectory = SRC;
  applySettings(settings, options);
  const version = settings.typeScriptVersion || undefined;
  const caseSensitive = options.useCaseSensitiveFileNames !== undefined ? options.useCaseSensitiveFileNames : true;
  let roots = inputFiles
    .map((file) => (options.configFile ? getNormalizedAbsolutePath(file.unitName, currentDirectory) : file.unitName))
    .filter((f) => !fileExtensionIs(f, ".json"));
  if (options.includeBuiltFile) roots.push("/.ts/" + options.includeBuiltFile);
  if (options.libFiles) for (const f of options.libFiles.split(",")) roots.push("/.lib/" + f);
  assign(
    options,
    convertToOptionsWithAbsolutePaths(options, (path) => getNormalizedAbsolutePath(path, currentDirectory)),
  );
  const host = makeHost(inputFiles.concat(otherFiles), currentDirectory, options, caseSensitive);
  const skip = length(roots) >= 100 || (!!options.skipLibCheck && !!options.declaration);
  const captured = settings.captureSuggestions === "true";
  const pre = !skip
    ? createProgram({
        rootNames: roots,
        options: { ...options, configFile: options.configFile, traceResolution: false },
        host,
        typeScriptVersion: version,
      })
    : undefined;
  let preErrors = pre && getPreEmitDiagnostics(pre);
  if (pre && captured)
    preErrors = concatenate(
      preErrors,
      flatMap(pre.getSourceFiles(), (f) => pre.getSuggestionDiagnostics(f)),
    );
  const program = createProgram({ rootNames: roots, options, host, typeScriptVersion: version });
  program.emit();
  let postErrors = getPreEmitDiagnostics(program);
  if (captured)
    postErrors = concatenate(
      postErrors,
      flatMap(program.getSourceFiles(), (f) => program.getSuggestionDiagnostics(f)),
    );
  const longer = length(preErrors) > postErrors.length ? preErrors : postErrors;
  const shorter = longer === preErrors ? postErrors : preErrors;
  const diagnostics =
    preErrors && preErrors.length !== postErrors.length
      ? [
          ...shorter,
          addRelatedInfo(
            createCompilerDiagnostic({
              category: DiagnosticCategory.Error,
              code: -1,
              key: "-1",
              message: `Pre-emit (${preErrors.length}) and post-emit (${postErrors.length}) diagnostic counts do not match! This can indicate that a semantic _error_ was added by the emit resolver - such an error may not be reflected on the command line or in the editor, but may be captured in a baseline here!`,
            }),
            createCompilerDiagnostic({
              category: DiagnosticCategory.Error,
              code: -1,
              key: "-1",
              message: `The excess diagnostics are:`,
            }),
            ...filter(longer, (p) => !some(shorter, (p2) => compareDiagnostics(p, p2) === 0)),
          ),
        ]
      : postErrors;
  const js = new Map(),
    dts = new Map();
  for (const [file, text] of host.outputs) {
    if (isJsPath(file) || fileExtensionIs(file, ".json")) js.set(file, text);
    else if (isDeclarationFileName(file)) dts.set(file, text);
  }
  return {
    program,
    options: program.getCompilerOptions(),
    diagnostics,
    js,
    dts,
    repeat: (extra) => compileTest(inputFiles, otherFiles, { ...settings, ...extra }, compilerOptions, original),
  };
}
