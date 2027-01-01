// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { readFileSync, realpathSync, statSync } from "node:fs";
import { diagnosticsChannel } from "../commonjs/cjs-command.js";
import { isAbsolute, resolve } from "node:path";
import { applyEdits, freshName } from "../commonjs/cjs-module-loader.js";
import { cjsExportNames } from "../commonjs/cjs-export-names.js";
import { wrapperNames } from "../commonjs/cjs-wrapper-names.js";
import {
  COMMONJS_LOAD,
  GUEST_BUILTINS,
  GUEST_ESM,
  GUEST_EXPORTS,
  GUEST_PACKAGES,
  WRITTEN_MODULES,
} from "../library/generated/commonjs.js";
import { projectGuestFilename } from "../../resolve/keyed-project-graph.js";
import { parseModule } from "../../resolve/module-specifiers.js";
import { LOADER_EXPORT } from "../contracts/cjs-loader-abi.js";
import { commonJsWrapper } from "../commonjs/commonjs-wrapper.js";
import { embeddedModules } from "./guest-data.js";
import { guestEsModule, templateImports } from "./guest-esm.js";

function commonJsTemplate(
  name: string,
  source: ReturnType<typeof parseModule>,
  builtins: Set<string>,
  data: Set<string>,
) {
  const importer = freshName(source, "__guestImport");
  const edits = templateImports(source, importer, builtins, data);
  const wrapped = commonJsWrapper(edits.length ? applyEdits(source.text, edits) : source.text);
  if (!wrapped) throw new Error("Invalid CommonJS wrapper in " + name);
  // Close over the importing record, including in functions that outlive the wrapper.
  // Preserve Node's five wrapper arguments and the original receiver.

  const code = edits.length
    ? `function(exports,require,module,__filename,__dirname){
      const ${importer}=guestImportFrom(module);
      return (${wrapped.code}).apply(this,arguments);
    }`
    : wrapped.code;

  return { code, dynamic: edits.length > 0 };
}

function registrations(root: string, names: readonly string[]) {
  let importsFromCopy = false;
  const modules = new Map<string, NonNullable<ReturnType<typeof guestEsModule>>>();
  const sources = new Map<string, { code: string; source: ReturnType<typeof parseModule> }>();
  const builtins = new Set<string>();
  const data = new Set<string>();
  for (const name of names) {
    const file = resolve(root, name);
    if (
      isAbsolute(name) ||
      !projectGuestFilename(root, file) ||
      !projectGuestFilename(realpathSync(root), realpathSync(file)) ||
      !statSync(file).isFile()
    )
      throw new Error("resolve.guestCommonJs must name files inside the project");
    const text = readFileSync(file, "utf8");
    const source = parseModule(file, text.replace(/^\uFEFF/, ""));
    const module = guestEsModule(source, builtins, data);
    if (module) {
      modules.set(text, module);
      continue;
    }
    if (sources.has(text)) continue;
    const { code, dynamic } = commonJsTemplate(name, source, builtins, data);
    if (dynamic) importsFromCopy = true;
    sources.set(text, { code, source });
    for (const { specifier } of wrapperNames(source).requires)
      if (GUEST_BUILTINS.has(specifier)) builtins.add(specifier);
  }

  return { importsFromCopy, modules, sources, builtins, data };
}

function builtinImports(builtins: ReadonlySet<string>) {
  const creator = builtins.has("node:module") || builtins.has("module");
  // Both public spellings refer to one loader, including when a
  // computed request names both. Scheme-only modules keep one key.
  const ids = [...builtins].filter((id) => id.startsWith("node:") || !builtins.has("node:" + id));
  const imports = ids.map((id, i) => `import { ${LOADER_EXPORT} as guestBuiltin${i} } from ${JSON.stringify(id)};`);
  const built = ids.flatMap((id, i) => {
    const alias = id.startsWith("node:") ? id.slice(5) : "node:" + id;
    const keys = GUEST_BUILTINS.has(alias) ? [id, alias] : [id];
    return keys.map((key) => `[${JSON.stringify(key)}]:guestBuiltin${i}`);
  });
  return { creator, imports, built };
}

function table<T>(entries: Map<string, T>, emit: (entry: T) => string) {
  return (
    "{__proto__:null," +
    [...entries].map(([text, entry]) => `[${JSON.stringify(text)}]:${emit(entry)}`).join(",\n") +
    "}"
  );
}

/** Only these source bodies may run, wherever the guest writes or copies them. */
export function guestCommonJs(root: string, names: readonly string[], preserve: boolean) {
  const { importsFromCopy, modules, sources, builtins, data } = registrations(root, names);
  const emit = (dynamic: boolean, projectData: ReadonlySet<string>) => {
    const embedded = embeddedModules(new Set([...data, ...projectData]), builtins);
    const { creator, imports, built } = builtinImports(builtins);
    const esm = dynamic || importsFromCopy || modules.size > 0;
    const factories = table(sources, ({ code, source }) => {
      if (!esm) return code;
      // Only an ES importer needs the names recognized by the CommonJS lexer.
      const { names, reexports } = cjsExportNames(source);
      const info = JSON.stringify({ names: [...names], reexports: [...reexports] });
      return `Object.assign(${code},{cjs:${info}})`;
    });
    const canSuspend = [...modules.values(), ...embedded.values()].some((entry) => entry.async);
    const esModules = esm
      ? `esModules:(fs,loader)=>${GUEST_ESM}(${table(modules, (entry) => entry.emit(canSuspend))},fs,{pathToFileURL,fileURLToPath},guestBuiltins,loader,registry,${GUEST_EXPORTS},${table(embedded, (entry) => entry.emit(canSuspend))}),`
      : "";
    return `
import { isBuiltin as guestIsBuiltin } from "node:module";
${creator ? 'import {inspect as guestInspect} from "node:util";' : ""}
import guestFs from "node:fs";
import guestPath from "node:path";
import { URL, pathToFileURL, fileURLToPath } from "node:url";
import { exit as guestExit, emitWarning, noDeprecation } from "node:process";
${imports.join("\n")}
const guestBuiltins = {__proto__:null,${built.join(",")}};
const guestLoader = ${COMMONJS_LOAD};
const guestPackages = ${GUEST_PACKAGES};
const guestBuiltin = (id, lookup) => guestBuiltins[id] !== undefined || (lookup && guestIsBuiltin(id));
const guestWritten = ${WRITTEN_MODULES}(${factories}, guestFilesystem, guestBuiltin);
function guestFilesystem(){
  // Node's CJS loader caches successful stat calls during synchronous startup.
  // Never cache a miss: a later copy may supply that file.
  let startup = new Map();
  function stat(name){
    if(registry.main?.loaded) startup=undefined;
    const known=startup?.get(name);
    if(known!==undefined)return known;
    try {
      const info=guestFs.statSync(name);
      const result=info.isDirectory()?true:info.isFile()?${preserve ? "name" : "guestFs.realpathSync(name)"}:undefined;
      if(result!==undefined)startup?.set(name,result);
      return result;
    } catch(error){if(error.code!=="ENOENT" && error.code!=="ENOTDIR")throw error;}
  }
  return {
    path:guestPath,
    ${esModules}
    packages:fs=>{
      ${creator ? `const Module=(guestBuiltins["node:module"]??guestBuiltins.module)();` : ""}
      const maps=guestPackages({...fs,${creator ? "Module,record:registry.record,makeRequire:guestRequire,inspect:guestInspect," : ""}isBuiltin:guestIsBuiltin,preserveSymlinks:${preserve}},{URL,pathToFileURL,fileURLToPath},{emitWarning,noDeprecation,env:{}});
      ${creator ? "Module.createRequire=maps.createRequire;" : ""}
      return maps;
    },
    read:name=>guestFs.readFileSync(name,"utf8"),
    isDirectory:name=>stat(name)===true,
    exact(name){const result=stat(name);return typeof result==="string"?result:undefined;},
    missing(what){console.error("js2 does not support "+what);return guestExit(1);}
  };
}
${esm ? "registry.executing = new WeakMap();" : ""}
const guestProgram = {
  executing: registry.executing,
  files:Object.create(null),
  cache:registry.cache,
  notFound:registry.missing,
  trace:registry.trace,
  requireBuiltin:id=>guestBuiltins[id]()
};
function guestRequire(owner, lookupPaths, forwarded = false){
  guestProgram.main=registry.main;
  return guestLoader.makeRequire(guestProgram,owner,{
    directory:owner.path, lookupPaths, forwarded, resolved:Object.create(null),written:guestWritten
  });
}
registry.guest = function(id,owner,lookup){
  const local=guestRequire(owner,undefined,true);
  return lookup ? local.resolve(id) : local(id);
};
${
  dynamic || importsFromCopy
    ? `function guestImportFrom(owner){
  return guestWritten.importFrom(guestProgram,owner.filename,guestRequire(owner));
}
registry.importFrom=guestImportFrom;`
    : ""
}
`;
  };
  return Object.assign(emit, {
    traceRequests: [...builtins].some(diagnosticsChannel),
    registerBuiltin(id: string) {
      if (!GUEST_BUILTINS.has(id)) return false;
      builtins.add(id);
      return true;
    },
  });
}
