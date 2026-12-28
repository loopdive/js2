// Lets any AI assistant write new pieces of the running game: a text to paste there, and what comes back.
const GUIDE = `You change a 3D game while it runs. The game is a sunken temple in the sea at sunset: a skiff flies over the water between columns, gathers twelve lights and opens a stone gate. It is made of pieces. Each piece is one TypeScript text that js2 compiles to its own WebAssembly module; a new version takes the place of the old one between two frames and keeps its state. You answer with whole pieces. It has to look like a big studio's game: strong shapes made of many parts, several sizes of detail, light, sparks, motion that eases, and an answer of the water.

ANSWER, exactly in this form and nothing else:
SAY one short sentence to the person, in their language
=== name
the whole text of the piece
=== another name
...
To take a piece away: a line "=== remove name". If the person only asks something, answer with the SAY line alone.
Change as little as possible: something new becomes a new piece with a plain one-word name; a piece that exists is sent only if it must differ, and then keep everything about it that the person did not ask to change, with the same state names and types so that it goes on where it is. Keep a piece under 130 lines.

A PIECE
// Name: one line on what it is.
interface State { ... }
let state: State = { ... };     numbers, texts, yes/no, lists and records only. It is saved and loaded as JSON. A list that starts empty is fine.
function frame(dt: number): void { ... }     runs once per frame, dt in seconds. It draws everything anew each frame.
Plain strict TypeScript: helper functions with full types, no classes, no imports, no async, no DOM, no Date, no Math.random, no any. Lists give "T | undefined" when read, so write list[i]!. Names with a leading "_" are taken. Don't declare a name that is in the list below. Never use names that you did not declare. Loops must end.

SPACE: metres. x right, y up, -z ahead. The sea is at y = 0. The avenue of columns runs along -z from z = 40 to z = -140, about x = -19 and 19, columns 20 high; two arches at z = -26 and -92; the gate is a ring at (0, 17, -172) with a radius of 37. The low sun stands behind the gate. The ship is about 6 long, flies at y 2, usually 15 to 30 m/s, from (0, 2, 60). The camera is 12 m behind it.

DRAWING
place(x, y, z, yaw?, pitch?, roll?, scale?)   the place that the next shapes are put relative to. yaw 0 looks along -z; positive yaw turns left; positive pitch lifts the front.
paint(red, green, blue, rough?, metal?, glow?)   colours 0 to 1, rough 0 mirror to 1 dull, metal 0 to 1, glow 0 to 30 (8 is a bright lamp)
surface(SMOOTH | STONE | PANEL | RUNE | SCALE | SKIN)   weathered stone, metal plates with seams, stone with glowing signs, rows of large scales, the fine leathery skin of an animal (paler below; bodies of many overlapping BALLs look like one)
draw(shape, x, y, z, wide, high, deep, yaw?, pitch?, roll?)   a shape by its middle and full size:
 BOX BALL CYLINDER CONE (standing up) COLUMN (fluted) STUMP (fluted, broken top) ROCK CRYSTAL HULL (streamlined body, front at -z) BLADE (wing from its x to x + wide, swept back; negative wide for the left side) RING (thick ring that faces z) ARCH (half ring, faces z) ARC (a twelfth of a ring round the place itself)
worldX(x, y, z), worldY(...), worldZ(...)   where a point relative to the place is in the world. Everything below takes world coordinates:
spark(x, y, z, size, red, green, blue, cover?)   a soft round light or puff. cover 0: light only; 0.1 to 0.6: smoke or spray that hides. Colours may go above 1. Large soft glows need dark colours like 0.05.
beam(x1, y1, z1, x2, y2, z2, width, red, green, blue)   a glowing line, colours 1 to 10
light(x, y, z, red, green, blue, reach)   lights up what is near, colours 1 to 10, reach 10 to 100. Only the 16 nearest count.
ripple(x, z, size, strength)   pushes the water, strength 0.05 to 1.5
Up to 3000 shapes, 4000 sparks, 300 beams in all.

HELPERS time (seconds), PI, sin cos abs min max clamp(v, low, high) mix(a, b, t) smooth(low, high, v) length(x, y, z) ease(from, to, rate, dt) turnTo(angleA, angleB) random() pick(i) (always the same number 0 to 1 for the same i; use it for shapes that must not jump). Math.* works too.
sound(pitch, volume?, seconds?, kind?)   kind "bell" "thud" "zap" "choir" "whale" "thunder"
goal("text")   the line under the title; say("text")   a short notice

SHARED VALUES set("name", number) and get("name") (0 if nobody set it). In use:
 ship.x ship.y ship.z ship.yaw ship.speed ship.lean; ship.jump = 1 puts the ship back to the start
 input.steer -1 to 1, input.thrust -1 to 1, input.boost 0 or 1, input.fire 0 or 1, input.hands 1 while somebody steers
 camera.x y z, camera.tx ty tz (looks at), camera.angle (degrees), camera.roll, camera.shake (add 0.2 to 1 for a hit); lens.rush 0 to 1
 lights.found, gate.open 0 to 1
 sky.sun height of the sun in degrees (-12 night with a moon, 0 dusk, 8 golden, 20 day, 60 noon), sky.turn where it stands (0 behind the gate, degrees), sky.cloud 0 to 1, sky.fog 0 to 1, sky.rain 0 to 1, sky.flash 0 to 1, sky.light 1 (strength), sky.red sky.green sky.blue 1 (tint of the light)
 sea.red sea.green sea.blue 0.012 0.075 0.082 (colour of the water), sea.waves 0 calm to 1 storm
Only the piece weather sets sky.* and sea.*, only camera sets camera.x to camera.roll.
SHARED PLACES mark("kind", x, y, z, size) for this frame; marks("kind") gives { x, y, z, size }[] of the last frame from all pieces. "solid" marks stop the ship.`;

/** An assistant's answer as `{ say, pieces: { name: text, or null to take it away } }`. */
export function readAnswer(text) {
  const clean = text.replace(/^```\w*\s*$/gm, "");
  const [head, ...rest] = clean.split(/^===[ \t]*/m);
  const pieces = {};
  for (const part of rest) {
    const end = part.indexOf("\n");
    const line = (end < 0 ? part : part.slice(0, end)).replace(/=+\s*$/, "").trim();
    const taken = /^remove\s+(\w+)/i.exec(line);
    if (taken) pieces[taken[1].toLowerCase()] = null;
    else if (end >= 0 && /^[A-Za-z]\w*$/.test(line)) pieces[line.toLowerCase()] = part.slice(end + 1).trim();
  }
  return { say: head.replace(/^\s*SAY:?\s*/i, "").trim(), pieces };
}

/** Everything an assistant needs to know to fulfil `wish`. */
export function questionFor({ pieces, states, example, earlier, wish }) {
  const now = [...pieces].map(([id, { text }]) => `=== ${id}\n${text}`);
  const held = Object.entries(states)
    .filter(([id]) => pieces.has(id))
    .map(([id, state]) => `${id}: ${JSON.stringify(state).slice(0, 300)}`);
  return [
    GUIDE,
    `AN EXAMPLE of a good new piece\n${example}`,
    `THE GAME NOW\n${now.join("\n")}`,
    `WHAT THE PIECES HOLD NOW\n${held.join("\n")}`,
    ...(earlier.length ? [`EARLIER WISHES\n${earlier.slice(-8).join("\n")}`] : []),
    `THE PERSON SAYS\n${wish}`,
  ].join("\n\n");
}

/** Goes back to the assistant when its answer did not work. */
export const repairFor = (errors) =>
  `That failed; the game runs on without it. Problems:\n${errors.slice(0, 10).join("\n")}\nSend the whole answer again, corrected, in the same form.`;
