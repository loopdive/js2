// The time, in a window. It needs the permission "time".
import { now } from "system";

const two = (value: number) => String(Math.floor(value)).padStart(2, "0");

export function frame(pictures = 0) {
  const seconds = now() / 1000;
  const time = [(seconds / 3600) % 24, (seconds / 60) % 60, seconds % 60].map(two).join(":");
  return { next: pictures + 1, screen: `\n   ${time} UTC\n\n   picture ${pictures + 1}\n` };
}
