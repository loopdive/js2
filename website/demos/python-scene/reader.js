// What the page adds to a scene's Python so that it can read the scene. A compiled module hands out numbers and what it
// printed, so these are functions of numbers, and the texts of the labels are printed when they change.

/** What the renderer needs of each thing, in the order of its buffer. */
export const LOOK = ["x", "y", "z", "size", "red", "green", "blue"];
export const PLACE = ["x", "y", "z"];
/** What a new version of the program takes over from the running one. */
export const MOTION = [...PLACE, "vx", "vy", "vz"];

/** Around the number of a label and its text in the output; no program prints it by accident. */
export const MARK = "\\x1f";
const LABEL_TEXT = /\x1f(\d+)\x1f([^\x1f]*)\x1f\n/g;

const reading = (name, list, fields) => `
def ${name}(place: int, field: int) -> float:
    each = ${list}[place]
${fields.map((field, index) => `    if field == ${index}:\n        return each.${field}`).join("\n")}
    return 0.0
`;

const writing = (fields) => `
def scene_restore(place: int, field: int, value: float) -> None:
    each = things[place]
${fields.map((field, index) => `    if field == ${index}:\n        each.${field} = value`).join("\n")}
`;

const LABELS = `
scene_shown: list[str] = []

def scene_label_count() -> int:
    return len(labels)
${reading("scene_label", "labels", PLACE)}
def scene_texts() -> None:
    for place in range(len(labels)):
        text = labels[place].text
        if place == len(scene_shown):
            scene_shown.append("")
        if scene_shown[place] != text:
            scene_shown[place] = text
            print(f"${MARK}{place}${MARK}{text}${MARK}")
`;

const setting = (name, value) => `
def scene_${name}_${value}() -> bool:
    return ${name} == "${value}"
`;

const assigns = (source, name) => new RegExp(`^${name}\\b[^=\\n]*=`, "m").test(source);

/** `source` with the functions that the page calls. */
export function withReader(source) {
  if (!assigns(source, "things")) return { error: { message: "The page draws the list `things`, which is missing." } };
  if (!/^def update\(/m.test(source))
    return { error: { message: "The page calls `update(time, step)` for each frame, which is missing." } };
  const kept = MOTION.filter((field) => new RegExp(`\\bself\\.${field}\\b`).test(source));
  const settings = { shape: "box", light: "middle" };
  const parts = [
    "\n\ndef scene_count() -> int:\n    return len(things)\n",
    reading("scene_thing", "things", LOOK),
    ...(kept.length ? [reading("scene_kept", "things", kept), writing(kept)] : []),
    ...(assigns(source, "labels") ? [LABELS] : []),
    ...Object.entries(settings).flatMap(([name, value]) => (assigns(source, name) ? [setting(name, value)] : [])),
  ];
  return { source: source + parts.join(""), kept };
}

/** The labels' texts in what a program printed, by number, and what else it printed. */
export function textsOf(output) {
  const texts = new Map([...output.matchAll(LABEL_TEXT)].map(([, place, text]) => [Number(place), text]));
  return { texts, output: output.replaceAll(LABEL_TEXT, "") };
}
