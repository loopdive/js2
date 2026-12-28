// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { LOOK, MARK, MOTION, PLACE, withReader } from "../demos/python-scene/reader.js";
import type { LinkedProgram } from "./program-link.js";

interface SceneSource {
  readonly entry: string;
  readonly sources: LinkedProgram;
  readonly kept: string[];
}

/** The numeric exports the renderer reads. The scene itself stays an ordinary JavaScript module. */
function javascriptReader(file: string, text: string, kept: string[]): string {
  const read = (name: string, list: string, fields: string[]) => `
export function scene_${name}(place: number, field: number): number {
  const item = ${list}[place];
  ${fields.map((field, index) => `if (field === ${index}) return item.${field};`).join("\n  ")}
  return 0;
}`;
  const shape = /export const shape\b/.test(text);
  const light = /export const light\b/.test(text);
  return `import { things, labels, update as animate${shape ? ", shape" : ""}${light ? ", light" : ""} } from "./${file}";
export function update(time: number, step: number, x: number, y: number, z: number, near: number): void {
  animate(time, step, x, y, z, near);
}
export function scene_count(): number { return things.length; }
export function scene_label_count(): number { return labels.length; }
${read("thing", "things", LOOK)}
${read("label", "labels", PLACE)}
${read("kept", "things", kept)}
export function scene_restore(place: number, field: number, value: number): void {
  const item = things[place];
  ${kept.map((field, index) => `if (field === ${index}) item.${field} = value;`).join("\n  ")}
}
const shown: string[] = [];
export function scene_texts(): void {
  for (let i = 0; i < labels.length; i++) {
    const text = labels[i].text;
    if (i === shown.length) shown.push("");
    if (text !== shown[i]) {
      shown[i] = text;
      console.log("${MARK}" + i + "${MARK}" + text + "${MARK}");
    }
  }
}
${shape ? 'export function scene_shape_box(): boolean { return shape === "box"; }' : ""}
${light ? 'export function scene_light_middle(): boolean { return light === "middle"; }' : ""}`;
}

/** Keep the editor source intact. The size measurement and the running preview compile the same files. */
export function sceneSource(sources: LinkedProgram, entry: string): SceneSource {
  const text = sources[entry]!;
  if (entry.endsWith(".py")) {
    const { source, kept, error } = withReader(text);
    if (error) throw new Error(error.message);
    return { entry, sources: { ...sources, [entry]: source }, kept };
  }
  const folder = entry.slice(0, entry.lastIndexOf("/") + 1);
  const reader = folder + "$scene.ts";
  const kept = text.includes(".vx") ? MOTION : PLACE;
  const source = javascriptReader(entry.slice(folder.length), text, kept);
  return { entry: reader, sources: { ...sources, [reader]: source }, kept };
}
