/** 1234567 as 1,234,567. */
export function groups(value: number): string {
  let rest = String(value);
  let text = "";
  while (rest.length > 3) {
    text = `,${rest.slice(-3)}${text}`;
    rest = rest.slice(0, -3);
  }
  return rest + text;
}
