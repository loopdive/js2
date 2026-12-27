/** The character for a brightness between 0 and 1. */
export function shade(light: number): string {
  const ramp = ".,-~:;=!*#$@";
  const step = Math.floor(light * ramp.length);
  return ramp[Math.max(0, Math.min(ramp.length - 1, step))];
}
