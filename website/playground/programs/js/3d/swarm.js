// 9,000 balls chase three leaders. Try reversing SWIRL or increasing PULL.
const COUNT = 9000;
const PULL = 10;
const SWIRL = 0.5;
const DRAG = 1;
const TAU = 2 * Math.PI;

let seed = 7;
function between(low, high) {
  seed = (seed * 48271) % 2147483647;
  return low + ((high - low) * seed) / 2147483647;
}

export const things = [];
export const labels = [];
for (let i = 0; i < COUNT; i++) {
  things.push({
    x: between(-5, 5),
    y: between(-3, 3),
    z: between(-5, 5),
    eager: between(0.4, 1.6),
    vx: 0,
    vy: 0,
    vz: 0,
    size: 0.05,
    red: 0.2,
    green: 0.2,
    blue: 0.2,
  });
}
for (let i = 0; i < 3; i++) labels.push({ x: 0, y: 0, z: 0, text: "" });

// The playground calls update for each frame. The pointer is at (x, y, z) when near is 1.
export function update(time, step, x, y, z, near) {
  for (let i = 0; i < 3; i++) {
    const angle = time * 0.7 + (i * TAU) / 3;
    labels[i].x = 4 * Math.cos(angle);
    labels[i].y = 1.8 * Math.sin(angle * 1.7);
    labels[i].z = 4 * Math.sin(angle);
  }

  const speeds = [0, 0, 0];
  const slower = 1 - DRAG * step;
  for (let i = 0; i < things.length; i++) {
    const ball = things[i];
    const leader = labels[i % 3];
    const dx = leader.x - ball.x;
    const dy = leader.y - ball.y;
    const dz = leader.z - ball.z;
    const pull = (PULL * ball.eager) / (Math.sqrt(dx * dx + dy * dy + dz * dz) + 0.6);
    ball.vx = (ball.vx + (dx - dz * SWIRL) * pull * step) * slower;
    ball.vy = (ball.vy + dy * pull * step) * slower;
    ball.vz = (ball.vz + (dz + dx * SWIRL) * pull * step) * slower;
    if (near) {
      // The pointer pushes nearby balls away.
      const px = ball.x - x;
      const py = ball.y - y;
      const pz = ball.z - z;
      const push = (30 / (1 + 4 * (px * px + py * py + pz * pz))) * step;
      ball.vx += px * push;
      ball.vy += py * push;
      ball.vz += pz * push;
    }
    ball.x += ball.vx * step;
    ball.y += ball.vy * step;
    ball.z += ball.vz * step;
    const speed = Math.sqrt(ball.vx * ball.vx + ball.vy * ball.vy + ball.vz * ball.vz);
    speeds[i % 3] += speed;
    const heat = Math.min(speed / 7, 1);
    ball.red = 0.04 + 1.4 * heat * heat;
    ball.green = 0.1 + 0.3 * heat * heat;
    ball.blue = 0.9 * (1 - heat);
  }
  for (let i = 0; i < 3; i++) {
    const average = speeds[i] / (COUNT / 3);
    labels[i].text = "Swarm " + (i + 1) + ": " + (Math.trunc(average * 10) / 10).toFixed(1) + " m/s";
  }
}
