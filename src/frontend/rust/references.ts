// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * What a function reaches through a pointer to one of its own locals it can name directly. Without the pointer the
 * local need not lie in memory. This is worth the most where a call was replaced by its body, as `next(&mut iterator)`.
 */
import { type Block, type Body, type LocalIndex, type Place, type RustType, type Rvalue, type Step } from "./mir.js";
import { rewrittenBlock } from "./rewrite.js";

/** A place in a local that is the same whenever the function gets there. */
type Target = Pick<Place, "local" | "path">;

export function withoutOwnPointers(body: Body, types: readonly RustType[]): Body {
  const targets = pointerTargets(body, types);
  if (targets.size === 0) return body;
  const direct = (place: Place): Place => {
    const target = place.path[0] === "*" && targets.get(place.local);
    return target ? direct({ ...place, local: target.local, path: joined(target.path, place.path.slice(1)) }) : place;
  };
  const blocks = body.blocks.map((block) => block && rewrittenBlock(block, { place: direct }));
  return { ...body, blocks: withoutUnread(blocks, body.parameters) };
}

function joined(start: readonly Step[], end: readonly Step[]): Step[] {
  const [last, first] = [start.at(-1), end[0]];
  if (typeof last === "number" && typeof first === "number")
    return [...start.slice(0, -1), last + first, ...end.slice(1)];
  return [...start, ...end];
}

/** The locals that hold the address of a place in another local, and nothing else ever. */
function pointerTargets(body: Body, types: readonly RustType[]): Map<LocalIndex, Target> {
  const values = new Map<LocalIndex, Rvalue | undefined>();
  const set = (local: LocalIndex, value?: Rvalue): void =>
    void values.set(local, values.has(local) ? undefined : value);
  for (let local = 1; local <= body.parameters; local++) set(local);
  for (const block of body.blocks)
    for (const statement of block?.code ?? []) {
      const whole = "value" in statement && statement.to.path.length === 0 ? statement.value : undefined;
      const by = {
        place: (place: Place, role: string): Place => {
          if (role !== "read" && place.path[0] !== "*") set(place.local, role === "written" ? whole : undefined);
          return place;
        },
      };
      rewrittenBlock({ code: [statement], end: "return" }, by);
    }
  const targets = new Map<LocalIndex, Target>();
  const seen = new Set<LocalIndex>();
  const targetOf = (local: LocalIndex): Target | undefined => {
    if (seen.has(local)) return targets.get(local);
    seen.add(local);
    const target = pointedBy(values.get(local));
    if (target) targets.set(local, target);
    return target;
  };
  const pointedBy = (value: Rvalue | undefined): Target | undefined => {
    if (!value) return undefined;
    if ("addressOf" in value) {
      const { local, path, type } = value.addressOf;
      if (types[type]!.tail) return undefined;
      const [first, ...rest] = path;
      const [start, behind] = first === "*" ? [targetOf(local), rest] : [{ local, path: [] }, path];
      // An index can have changed when the function gets to the use of the pointer.
      return start && behind.every((step) => typeof step === "number")
        ? { local: start.local, path: joined(start.path, behind) }
        : undefined;
    }
    const from = "use" in value ? value.use : "transmute" in value ? value.transmute : undefined;
    const isLocal = typeof from === "object" && "copy" in from && from.copy.path.length === 0;
    return isLocal ? targetOf(from.copy.local) : undefined;
  };
  for (const local of values.keys()) targetOf(local);
  return targets;
}

/** Leaves out the assignments to locals that nothing reads. */
function withoutUnread(blocks: Body["blocks"], parameters: number): Body["blocks"] {
  const used = new Set<LocalIndex>([0]);
  const note = {
    place: (place: Place, role: string): Place => {
      if (role !== "written" || place.path.includes("*")) used.add(place.local);
      for (const step of place.path) if (typeof step === "object" && "index" in step) used.add(step.index);
      return place;
    },
  };
  for (const block of blocks) if (block) rewrittenBlock(block, note);
  const isUnread = (local: LocalIndex): boolean => local > parameters && !used.has(local);
  let changed = false;
  const rest = blocks.map((block): Block | null => {
    const code = block?.code.filter((statement) => !("value" in statement && isUnread(statement.to.local)));
    if (!block || code!.length === block.code.length) return block;
    changed = true;
    return { ...block, code: code! };
  });
  return changed ? withoutUnread(rest, parameters) : rest;
}
