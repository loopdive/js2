// One version of the scene: starts its module, runs a frame of it and reads the things out.
import { printedText, reportedText } from "../../../src/shared/contracts/native-output.ts";
import { LOOK, textsOf } from "./reader.js";

/** Numbers for each thing in the renderer's buffer; the last one is free. */
const STRIDE = LOOK.length + 1;

let scene;
let fields;
let printed = 0;

/** Runs `call`, and answers what it printed and the error that ended it. */
function outcomeOf(call) {
  let thrown;
  try {
    call();
  } catch (error) {
    thrown = error;
  }
  const text = printedText(scene, printed);
  printed += text.length;
  if (!thrown) return textsOf(text);
  const report = reportedText(text);
  return report ? { ...textsOf(report.output), error: report.error } : { ...textsOf(text), error: String(thrown) };
}

export async function start({ module, kept, state }) {
  scene = (await WebAssembly.instantiate(module)).instance.exports;
  fields = kept;
  printed = 0;
  const outcome = outcomeOf(() => {
    scene.__module_init();
    if (state) restore(state);
  });
  return { ...outcome, box: scene.scene_shape_box?.() === 1, middle: scene.scene_light_middle?.() === 1 };
}

/** The motion of all things, by the names of the fields. */
export function keep() {
  const count = scene.scene_count();
  return Object.fromEntries(
    fields.map((name, field) => [
      name,
      Float64Array.from({ length: count }, (_, place) => scene.scene_kept(place, field)),
    ]),
  );
}

function restore(state) {
  const count = scene.scene_count();
  fields.forEach((name, field) => {
    state[name]?.subarray(0, count).forEach((value, place) => scene.scene_restore(place, field, value));
  });
}

export function frame({ time, step, pointer, buffer }) {
  const started = performance.now();
  // A program whose update() takes fewer numbers leaves the others out.
  const outcome = outcomeOf(() => {
    scene.update(time, step, ...pointer);
    scene.scene_texts?.();
  });
  const updated = performance.now();
  if (outcome.error) return { ...outcome, buffer };
  const count = scene.scene_count();
  const size = count * STRIDE * 4;
  const looks = new Float32Array(buffer.byteLength < size ? new ArrayBuffer(size) : buffer);
  for (let place = 0; place < count; place++)
    for (let field = 0; field < LOOK.length; field++) looks[place * STRIDE + field] = scene.scene_thing(place, field);
  const labels = Array.from({ length: scene.scene_label_count?.() ?? 0 }, (_, place) =>
    [0, 1, 2].map((axis) => scene.scene_label(place, axis)),
  );
  const read = performance.now();
  return { ...outcome, count, labels, buffer: looks.buffer, updateTime: updated - started, readTime: read - updated };
}
