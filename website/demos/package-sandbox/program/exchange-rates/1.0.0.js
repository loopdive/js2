/** `amount` in another currency, by the rates that the shop publishes at `address`. */
export async function convert(amount, currency, address) {
  const response = await fetch(address);
  const rates = JSON.parse(await response.text());
  return amount * rates[currency];
}
