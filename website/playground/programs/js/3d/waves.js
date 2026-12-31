// The pointer drops a stone into the waves. Try changing HEIGHT or shape.
const SIDE = 90;
const HEIGHT = 0.55;
export const shape = "box";

export const things = [];
export const labels = [{ x: 0, y: 0, z: 0, text: "" }];

for (let row = 0; row < SIDE; row++) {
  for (let column = 0; column < SIDE; column++) {
    things.push({
      x: (column - SIDE / 2) * 0.14,
      y: 0,
      z: (row - SIDE / 2) * 0.14,
      size: 0.062,
      red: 0,
      green: 0,
      blue: 0,
    });
  }
}

function height(x, z, time) {
  const far = Math.sqrt(x * x + z * z);
  return HEIGHT * (Math.sin(far * 1.6 - time * 2.2) + 0.5 * Math.sin(x * 1.1 + time) + 0.4 * Math.cos(z * 1.7 - time));
}

// The playground calls update for each frame. The pointer is at (x, y, z) when near is 1.
export function update(time, step, x, y, z, near) {
  let top = things[0];
  for (const box of things) {
    box.y = height(box.x, box.z, time);
    if (near) {
      const dx = box.x - x;
      const dz = box.z - z;
      const far = Math.sqrt(dx * dx + dz * dz);
      box.y += (1.2 * Math.cos(far * 5 - time * 8)) / (1 + far * far * 2);
    }
    const level = box.y / (HEIGHT * 3.8) + 0.5;
    box.red = 0.02 + 0.55 * level * level;
    box.green = 0.06 + 0.5 * level;
    box.blue = 0.45 + 0.2 * level;
    if (box.y > top.y) top = box;
  }
  const crest = labels[0];
  crest.x = top.x;
  crest.y = top.y + 0.15;
  crest.z = top.z;
  crest.text = "Highest: " + (Math.trunc(top.y * 10) / 10).toFixed(1) + " m";
}
