// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// Part of a program, see compile.js. After src/testRunner/compilerRunner.ts (Apache-2.0). Text crosses into and out of
// the program one character at a time, so that the same exports work in Node and in a module without a host.
function runCase(fileName, code, overrides) {
  const settings = { ...extractSettings(code), ...overrides };
  const { units, tsConfig, tsConfigUnit } = makeUnits(code, fileName, settings);
  const testFile = (u) => ({ unitName: u.name, content: u.content });
  let inputs = [],
    others = [],
    configFiles = [],
    configOptions;
  const emits = units.some((u) => !fileExtensionIs(u.name, ".d.ts"));
  if (tsConfig) {
    configOptions = cloneCompilerOptions(tsConfig.options);
    configFiles.push(testFile(tsConfigUnit));
    for (const unit of units)
      (tsConfig.fileNames.includes(getNormalizedAbsolutePath(unit.name, SRC)) ? inputs : others).push(testFile(unit));
  } else {
    if (settings.baseUrl !== undefined && !isRootedDiskPath(settings.baseUrl))
      settings.baseUrl = getNormalizedAbsolutePath(settings.baseUrl, SRC);
    const last = units[units.length - 1];
    if (settings.noImplicitReferences || /require\(/.test(last.content) || /reference\spath/.test(last.content)) {
      inputs.push(testFile(last));
      units.forEach((u) => {
        if (u.name !== last.name) others.push(testFile(u));
      });
    } else inputs = units.map(testFile);
  }
  if (configOptions && configOptions.configFilePath !== undefined)
    configOptions.configFile.fileName = configOptions.configFilePath;
  const result = compileTest(inputs, others, settings, configOptions, settings.currentDirectory);
  const { diagnostics, program, options } = result;
  const parts = [];
  const part = (name, make) => {
    let text;
    try {
      text = make();
    } catch (e) {
      text = "threw " + (e && e.message);
    }
    parts.push(name + "\u0002" + text);
  };
  part("errors", () =>
    diagnostics.length ? errorBaseline(configFiles.concat(inputs, others), diagnostics, !!options.pretty) : "",
  );
  part("js", () => (emits ? jsBaseline(fileName, result, configFiles, inputs, others, settings) : ""));
  if (!(settings.noTypesAndSymbols && settings.noTypesAndSymbols.toLowerCase() === "true")) {
    const files = inputs.concat(others).filter((f) => !!program.getSourceFile(f.unitName));
    const walker = new TypeWriterWalker(program, !!length(diagnostics));
    part("types", () => walkBaseline(fileName, program, files, false, walker));
    part("symbols", () => walkBaseline(fileName, program, files, true, walker));
  }
  return parts.join("\u0001");
}

let __in = "",
  __out = "";
export function put(code) {
  __in += String.fromCharCode(code);
}
/** Takes the text put so far as the file `name\0text` that every test can read. */
export function file() {
  const at = __in.indexOf("\0");
  __base.set(__in.slice(0, at), __in.slice(at + 1));
  __in = "";
  return __base.size;
}
/** Runs the test `name\0overrides as JSON\0text` and answers the length of its result. */
export function test() {
  const a = __in.indexOf("\0"),
    b = __in.indexOf("\0", a + 1);
  const name = __in.slice(0, a),
    overrides = JSON.parse(__in.slice(a + 1, b)),
    text = __in.slice(b + 1);
  __in = "";
  try {
    __out = runCase(name, text, overrides);
  } catch (e) {
    __out = "threw " + (e && e.message);
  }
  return __out.length;
}
export function at(k) {
  return __out.charCodeAt(k);
}
