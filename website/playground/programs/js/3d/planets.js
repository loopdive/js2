// The planets, an asteroid belt and Saturn's ring. Sizes and distances are not to scale.
const SPEED = 1;
const ROCKS = 4000;
const RING = 1600;
const TAU = 2 * Math.PI;
export const light = "middle";

let seed = 11;
function between(low, high) {
  seed = (seed * 48271) % 2147483647;
  return low + ((high - low) * seed) / 2147483647;
}

class Body {
  constructor(distance, size, red, green, blue) {
    this.distance = distance;
    this.size = size;
    this.red = red;
    this.green = green;
    this.blue = blue;
    this.start = 0;
    this.height = 0;
    this.x = 0;
    this.y = 0;
    this.z = 0;
  }
}

export const things = [new Body(0, 0.9, 3, 1.7, 0.5)];
export const labels = [];

function planet(name, distance, size, red, green, blue) {
  const body = new Body(distance, size, red, green, blue);
  body.start = between(0, TAU);
  things.push(body);
  labels.push({ name, x: 0, y: 0, z: 0, text: name });
  return body;
}

planet("Mercury", 1.5, 0.12, 0.6, 0.55, 0.5);
planet("Venus", 2.1, 0.2, 0.9, 0.7, 0.35);
planet("Earth", 2.8, 0.22, 0.15, 0.4, 0.95);
planet("Mars", 3.5, 0.16, 0.9, 0.3, 0.15);
planet("Jupiter", 5.6, 0.5, 0.8, 0.6, 0.45);
const saturn = planet("Saturn", 7.4, 0.42, 0.85, 0.72, 0.45);
planet("Uranus", 8.9, 0.3, 0.5, 0.85, 0.9);
planet("Neptune", 10, 0.3, 0.2, 0.35, 0.95);

for (let i = 0; i < ROCKS; i++) {
  const grey = between(0.2, 0.5);
  const rock = new Body(between(4, 4.8), between(0.012, 0.035), grey, grey * 0.9, grey * 0.8);
  rock.start = between(0, TAU);
  rock.height = between(-0.12, 0.12);
  things.push(rock);
}
const ringsFrom = things.length;
for (let i = 0; i < RING; i++) {
  const grain = new Body(between(0.6, 1), 0.016, 0.75, 0.68, 0.5);
  grain.start = between(0, TAU);
  things.push(grain);
}

// The playground calls update for each frame.
export function update(time) {
  for (let i = 1; i < ringsFrom; i++) {
    const body = things[i];
    // Kepler's third law gives a longer year to a more distant planet.
    const years = (SPEED * time * 0.8) / (body.distance * Math.sqrt(body.distance));
    const angle = body.start + years * TAU;
    body.x = body.distance * Math.cos(angle);
    body.z = body.distance * Math.sin(angle);
    body.y = body.height;
    if (i <= labels.length) {
      const label = labels[i - 1];
      label.x = body.x;
      label.y = body.y + body.size + 0.15;
      label.z = body.z;
      label.text = label.name + ", year " + (Math.trunc(years) + 1);
    }
  }
  for (let i = ringsFrom; i < things.length; i++) {
    const grain = things[i];
    const angle = grain.start + time / grain.distance;
    grain.x = saturn.x + grain.distance * Math.cos(angle);
    grain.y = saturn.y + grain.distance * Math.sin(angle) * 0.35;
    grain.z = saturn.z + grain.distance * Math.sin(angle);
  }
}
