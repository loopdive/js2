// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// Parse only. The module must never be linked or evaluated by the build process.
import { readFileSync } from "node:fs";
import nodeModule from "node:module";
import { Script, SourceTextModule } from "node:vm";

function check(source, inputType) {
  try {
    if (inputType === "module") new SourceTextModule(source);
    else new Script(source);
    return { inputType, source };
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    return { inputType, error: String(error) };
  }
}

// Import and export syntax can disappear on type erasure. Node commits to the
// module goal when the initial script parse already identified such syntax.
function classify(source, inputType, detectModule) {
  if (inputType) return check(source, inputType);
  const script = check(source, "commonjs");
  if (!script.error || !detectModule) return script;
  const module = check(source, "module");
  if (
    !module.error ||
    [
      "SyntaxError: Cannot use import statement outside a module",
      "SyntaxError: Cannot use 'import.meta' outside a module",
      "SyntaxError: Unexpected token 'export'",
    ].includes(script.error)
  )
    return module;
  return script;
}

function prepare({ source, inputType, detectModule, stripTypes }) {
  const typed = inputType?.endsWith("-typescript");
  const goal = inputType?.replace(/-typescript$/, "");
  const js = typed && stripTypes ? undefined : classify(source, typed ? "commonjs" : goal, detectModule);
  if (js && (!js.error || !stripTypes || inputType || !nodeModule.stripTypeScriptTypes)) return js;
  let stripped;
  try {
    stripped = nodeModule.stripTypeScriptTypes(source);
  } catch (error) {
    if (error.code !== "ERR_INVALID_TYPESCRIPT_SYNTAX" && error.code !== "ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX")
      throw error;
    return js ?? { inputType: goal, error: String(error) };
  }
  const module = js?.inputType === "module";
  return classify(stripped, module ? "module" : goal, detectModule);
}

process.stdout.write(JSON.stringify(prepare(JSON.parse(readFileSync(0, "utf8")))));
