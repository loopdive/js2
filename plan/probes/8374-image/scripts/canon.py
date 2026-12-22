p='src/ir/program/operation-lift-proto.ts'; s=open(p).read()
s=s.replace("""    const operands = uses.map((v) => {
      const constant = rebuild(v, c.definitions);
      if (constant) return constant;
""","""    // Canonical: the set of helpers is finite, so an image can hold it. A constant stays one only where the operation
    // selects its algorithm by it (a realm constructor); a site's knowledge of kinds is dropped.
    const canon = !!G.__CANON;
    const i = instr as Any;
    const selects = (v: IrValueId): boolean =>
      !canon || (v === i.callee) || (i.kind === "call" && i.args[1] === v && closureMethodArity(i.target.name) !== undefined) || (i.kind === "dyn.member_get" && v === i.key && NAMED.has((rebuild(v, c.definitions)?.[0] as Any)?.value));
    const operands = uses.map((v) => {
      const constant = selects(v) ? rebuild(v, c.definitions) : undefined;
      if (constant) return constant;
""")
s=s.replace("known.length < c.admitted.length ? { kinds: known }","!canon && known.length < c.admitted.length ? { kinds: known }")
s=s.replace("""    const method = methodName(instr, c.definitions);
    const resultType""","""    if (params.some(({ type }) => !(type?.kind === "dynamic" || type?.kind === "string" || (type?.kind === "val" && ["f64", "i32", "externref"].includes(type.val.kind))))) return lower(instr);
    const method = methodName(instr, c.definitions);
    const resultType""")
s=s.replace("""const templates = new Map""","""/** Names a constant read answers specially (`dynamic-member-access.ts` `constantRead`). */
const NAMED = new Set<string>(["prototype", "length", "description", "constructor", "stack", "stackTraceLimit", "__proto__", "caller", "arguments", "name", "message"]);
const templates = new Map""",1)
open(p,'w').write(s)
