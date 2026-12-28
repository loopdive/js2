// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The parts of the value bridge that depend on a particular WIT world. */
import { COMPONENT_CALL, RUN_REALM_JOBS, VALUE_BRIDGE_PREFIX as B } from "../../shared/contracts/value-bridge-abi.js";
import type { HelperWriter } from "../../value-bridge-helpers.js";
import type { ComponentWorld } from "./world.js";

export function componentBridge({ imports, functions, wide, resources, character, guest }: ComponentWorld) {
  const handles = new Set(functions.filter((fn) => !fn.direct).map((fn) => fn.coreName));
  const names = imports.map((fn) => fn.coreName);
  const declarations = names.map((name, i) => `import { ${B}host${i} as ${name} } from "./${B}values.js";`).join("\n");
  function extend(helper: HelperWriter, forget: string) {
    const code: string[] = [];
    const channels = resources.some((r) => typeof r !== "string");
    if (imports.length || channels) {
      code.push(`function ${COMPONENT_CALL}(id, args) { return 0; }`);
      code.push(`function ${B}forgetImport(from){${forget}}`);
      imports.forEach(({ params, async }, i) => {
        const args = params.map((_, j) => "p" + j).join(", ");
        code.push(`export function ${B}host${i}(${args}) {
          const from=${B}kept;
          const index = ${COMPONENT_CALL}(${i}, ${B}keep_object([${args}]));
          const answer=${B}values[index];
          ${B}forgetImport(from);
          return ${async ? "Promise.resolve(answer)" : "answer"};
        }`);
      });
    }
    if (character) {
      helper("char", { code: "number" }, "any", "return String.fromCodePoint(code);", "primitive");
      helper("codepoint", { v: "any" }, "number", "const c=v.codePointAt(0); return v.length===(c>65535?2:1)?c:-1;");
    }
    if (wide) {
      // Each half fits in a bridge number without rounding.
      helper("wide", { hi: "number", lo: "number" }, "any", "return (BigInt(hi) << 32n) | BigInt(lo);", "primitive");
      helper("low", { v: "any" }, "number", "return Number(BigInt.asUintN(32,v));");
      helper("high", { v: "any" }, "number", "return Number(BigInt.asUintN(32,v >> 32n));");
    }
    if (functions.some((fn) => fn.async)) {
      helper(
        "watch_task",
        { v: "any" },
        "any",
        `const task={done:false};
        v.then(x=>{task.value=x;task.done=true},e=>{task.value=e;task.done=true;task.failed=true});
        ${RUN_REALM_JOBS}();
        return task;`,
        "object",
      );
      helper("completed", { task: "any" }, "number", "return task.done?1:0;");
      helper("settle", { task: "any" }, "any", `if(task.failed)${B}threw=1;return task.value;`);
    }
    if (functions.some((fn) => fn.result?.kind === "variant" && fn.result.result)) {
      helper("failure", { v: "any", text: "number" }, "any", `return {tag:"err", val:text ? String(v) : v};`, "object");
    }
    if (guest.size) {
      // A resource representation lives across calls. Keep it separate from the temporary handles.
      code.push(`const ${B}objects=new Map();const ${B}live=new Map();let ${B}serial=0;`);
      helper(
        "publish",
        { v: "any" },
        "number",
        `
        if(${B}live.has(v))return -1;
        const rep=++${B}serial;
        ${B}objects.set(rep,v);${B}live.set(v,rep);return rep;`,
      );
      helper("lookup", { rep: "number" }, "any", `return ${B}objects.get(rep);`);
      helper(
        "destroy",
        { rep: "number" },
        "void",
        `
        const v=${B}objects.get(rep);
        ${B}live.delete(v);${B}objects.delete(rep);`,
      );
    }
    if (resources.length) {
      // Unforgeable, call-local tokens. An owned value moves once, a borrow cannot be moved.
      code.push(`const ${B}tokens = new Map(); let ${B}pending = [];`);
      if (channels) {
        helper("mark", {}, "number", `return ${B}kept;`);
        helper("next_item", { v: "any" }, "any", "return v.read();");
        code.push(`function ${B}readEndpoint() {
          const e=${B}tokens.get(this);
          if(!e)throw new Error("Closed component endpoint");
          if(e.done)return undefined;
          const from=${B}kept;
          const index=${COMPONENT_CALL}(-1-e.id,+e.rep);
          if(index<0)e.done=true;
          if(index===-1)return undefined;
          const item=${B}values[index<0?-2-index:index];
          ${B}forgetImport(from);
          return item;
        }`);
      }
      helper(
        "acquire",
        { id: "number", rep: "number", borrow: "number" },
        "any",
        `
        const token=${channels ? "{read:" + B + "readEndpoint}" : "{}"}; ${B}tokens.set(token,{id,rep,borrow});
        ${B}pending.push(token); return token;`,
        "object",
      );
      helper(
        "transfer",
        { token: "any", id: "number", borrow: "number" },
        "number",
        `
        const entry=${B}tokens.get(token);
        if (!entry || entry.id!==id || (!borrow && entry.borrow)) return -1;
        if(!borrow) ${B}tokens.delete(token);
        return entry.rep;`,
      );
      helper(
        "remaining",
        {},
        "number",
        `
        while(${B}pending.length){
          const token=${B}pending.pop();
          const entry=${B}tokens.get(token);
          if(entry){${B}tokens.delete(token); return entry.id*4294967296+entry.rep;}
        }
        return -1;`,
      );
    }
    return code.join("\n") + "\n";
  }
  return { handles, names, declarations, extend };
}
