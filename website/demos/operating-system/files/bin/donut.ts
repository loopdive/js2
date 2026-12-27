// A turning ring, drawn as text. Change it, or lib/shade.ts, while it runs.
import { shade } from "../lib/shade.ts";

const WIDTH = 72;
const HEIGHT = 26;

/** Gets what the last frame left, and leaves something for the next. */
export function frame(angle = 0) {
  const depth: number[] = new Array(WIDTH * HEIGHT).fill(0);
  const picture: string[] = new Array(WIDTH * HEIGHT).fill(" ");
  const sinA = Math.sin(angle),
    cosA = Math.cos(angle);
  const sinB = Math.sin(angle / 2),
    cosB = Math.cos(angle / 2);
  for (let j = 0; j < 6.28; j += 0.07) {
    const sinJ = Math.sin(j),
      ring = Math.cos(j) + 2;
    for (let i = 0; i < 6.28; i += 0.02) {
      const sinI = Math.sin(i),
        cosI = Math.cos(i);
      const near = 1 / (sinI * ring * sinA + sinJ * cosA + 5);
      const turned = sinI * ring * cosA - sinJ * sinA;
      const x = Math.floor(WIDTH / 2 + 34 * near * (cosI * ring * cosB - turned * sinB));
      const y = Math.floor(HEIGHT / 2 + 17 * near * (cosI * ring * sinB + turned * cosB));
      const at = x + WIDTH * y;
      if (y < 0 || y >= HEIGHT || x < 0 || x >= WIDTH || near <= depth[at]) continue;
      depth[at] = near;
      const light =
        (sinJ * sinA - sinI * Math.cos(j) * cosA) * cosB -
        sinI * Math.cos(j) * sinA -
        sinJ * cosA -
        cosI * Math.cos(j) * sinB;
      picture[at] = shade(light / 1.5);
    }
  }
  let screen = "";
  for (let y = 0; y < HEIGHT; y++) screen += picture.slice(y * WIDTH, (y + 1) * WIDTH).join("") + "\n";
  return { next: angle + 0.05, screen };
}
