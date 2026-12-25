// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#2094) Post-link scan of the import section: the backstop behind the `addImport` gate. A host import that survived
 * dead-import elimination fails instantiation where no host provides it (#2073/#2075).
 *
 * On `wasi` and with `--no-host-imports` a leak is an error. On plain `--target standalone` it is a warning (#2961), as a
 * JavaScript embedder may provide the import; the binary is the same either way. `JS2WASM_STANDALONE_LEAK_SCAN=0` turns
 * the standalone scan off for A/B runs.
 */
import {
  hasCertifiedStandaloneClockCapabilityProvider,
  isValidatedPlatformCapabilityImport,
} from "../../capability-registry.js";
import { isDomCapabilityImportName, isDomInteractionImportName } from "../../dom-capability-contract.js";
import { readEnv } from "../../env.js";
import { type NodeBuiltinImport, nodeBuiltinClassStub } from "../../import-resolver.js";
import type { WasmModule } from "../../ir/types.js";
import { reportErrorNoNode } from "../context/errors.js";
import type { CodegenContext } from "../context/types.js";
import { buildLeakedHostImportError, scanForLeakedHostImports } from "../host-import-allowlist.js";

/** (#9006) The Node module an `env` import stands for, if the program imported it from one. */
export function nodeModuleOfHostImport(name: string, builtins: readonly NodeBuiltinImport[]): string | undefined {
  const bound = builtins.find(
    ({ moduleName, namedBindings }) => name === `__node_${moduleName}` || namedBindings?.includes(name),
  );
  if (bound) return bound.moduleName;
  // `__nodefn__crypto__randomBytes`, and the members of a class: `events_EventEmitter_new`.
  const [, functionModule] = /^__nodefn__(.+?)__/.exec(name) ?? [];
  if (functionModule) return functionModule;
  const [, classModule, className] = /^([a-z]+)_([A-Za-z]+)_/.exec(name) ?? [];
  return classModule && className && nodeBuiltinClassStub(classModule, className) !== null ? classModule : undefined;
}

/** Whether an embedder capability that the program asked for, and that the registry validated, provides the import. */
function hasCertifiedProvider(ctx: CodegenContext, mod: WasmModule, module: string, name: string): boolean {
  const { environment } = ctx.targetProfile;
  if (module !== "env" || environment !== "none") return false;
  if (name === "__date_now") {
    return hasCertifiedStandaloneClockCapabilityProvider(
      mod,
      ctx.requiresStandaloneClockCapability === true,
      environment,
    );
  }
  const capabilities = [
    ["timers", ctx.requiresStandaloneTimerCallbackDispatch, name === "__timer_set_timeout"],
    ["dom", ctx.requiresStandaloneDomCapability, isDomCapabilityImportName(name)],
    ["dom-interaction", ctx.requiresStandaloneDomInteractionCapability, isDomInteractionImportName(name)],
  ] as const;
  return capabilities.some(
    ([capability, isRequired, isItsImport]) =>
      isRequired &&
      isItsImport &&
      mod.imports.some(
        (entry, index) =>
          entry.module === module &&
          entry.name === name &&
          isValidatedPlatformCapabilityImport(mod, index, capability, "embedder", "none"),
      ),
  );
}

export function reportLeakedHostImports(
  ctx: CodegenContext,
  mod: WasmModule,
  nodeBuiltins: readonly NodeBuiltinImport[] = [],
): void {
  // (#6686) the standalone scan audits the standalone deliverable, not the regime in a JS environment
  const warns = ctx.targetProfile.target === "standalone" && readEnv("JS2WASM_STANDALONE_LEAK_SCAN") !== "0";
  if (!ctx.strictNoHostImports && !warns) return;
  const severity = ctx.strictNoHostImports ? "error" : "warning";
  // #2783 — `--link`'d namespaces survive as link-time imports, not leaks.
  for (const leak of scanForLeakedHostImports(mod.imports, ctx.linkedNamespaces)) {
    const { module, name } = leak;
    if (hasCertifiedProvider(ctx, mod, module, name)) continue;
    if (nodeModuleOfHostImport(name, nodeBuiltins) === undefined)
      reportErrorNoNode(ctx, buildLeakedHostImportError(leak, severity), severity, "host-import-leak");
  }
  // The gate of `addImport` drops a member of a Node class on `wasi`, and its call then does nothing.
  for (const { module, name } of [...mod.imports, ...(mod.strictDroppedHostImports ?? [])]) {
    const nodeModule = module === "env" ? nodeModuleOfHostImport(name, nodeBuiltins) : undefined;
    if (nodeModule === undefined) continue;
    const message =
      `Node's module '${nodeModule}' is not available without a JavaScript host: the program uses it through ` +
      `'env.${name}', which nothing provides on --target ${ctx.targetProfile.target}.`;
    reportErrorNoNode(ctx, message, severity, "missing-node-module");
  }
}
