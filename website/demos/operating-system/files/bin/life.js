// The Game of Life, in a window. What it remembers is the list of rows that it hands over.
const WIDTH = 72;
const HEIGHT = 24;

function firstRows() {
  const rows = [];
  let seed = 7;
  for (let y = 0; y < HEIGHT; y++) {
    let row = "";
    for (let x = 0; x < WIDTH; x++) {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      row += seed % 1000 < 300 ? "o" : " ";
    }
    rows.push(row);
  }
  return rows;
}

function neighbours(rows, x, y) {
  let count = 0;
  for (let dy = -1; dy <= 1; dy++)
    for (let dx = -1; dx <= 1; dx++) {
      const row = rows[(y + dy + HEIGHT) % HEIGHT];
      if ((dx !== 0 || dy !== 0) && row[(x + dx + WIDTH) % WIDTH] === "o") count++;
    }
  return count;
}

export function frame(rows = firstRows()) {
  const next = rows.map((row, y) => {
    let line = "";
    for (let x = 0; x < WIDTH; x++) {
      const count = neighbours(rows, x, y);
      line += count === 3 || (count === 2 && row[x] === "o") ? "o" : " ";
    }
    return line;
  });
  return { next, screen: rows.join("\n") + "\n" };
}
