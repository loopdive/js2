const COLORS = [
  [250, 190, 80],
  [90, 170, 255],
  [235, 100, 150],
];
const SIZE = 360;
const SIDE = 40;

document.body.innerHTML = `
  <canvas id="chart" width="${SIZE}" height="${SIZE + 110}"></canvas>
  <label>Learning rate <input id="rate" type="range" min="-4" max="-1" step="0.1" value="-2">
  <output id="shown">0.0100</output></label>`;

function pencil(canvas: HTMLCanvasElement): CanvasRenderingContext2D {
  return canvas.getContext("2d")!;
}
function sheet(width: number, height: number): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  return canvas;
}
const chart = document.getElementById("chart") as HTMLCanvasElement;
// A picture is drawn out of sight and shown when it is complete.
const hidden = sheet(chart.width, chart.height);
const map = pencil(hidden);
const places = sheet(SIDE, SIDE);
const slider = document.getElementById("rate") as HTMLInputElement;
const shown = document.getElementById("shown")!;
const losses: number[] = [];
let xs: number[] = [];
let ys: number[] = [];
let arms: number[] = [];

slider.addEventListener("input", () => {
  shown.textContent = learning_rate().toFixed(4);
});

/** Python asks for it in every step, so the slider works while the model trains. */
export function learning_rate(): number {
  return 10 ** Number(slider.value);
}

export function plot_points(x: number[], y: number[], arm: number[]): void {
  xs = x;
  ys = y;
  arms = arm;
  drawPoints();
  show();
}

/** `guess`: for each place of a grid the probabilities of the three arms. */
export function plot_model(step: number, loss: number, guess: number[]): void {
  const dots = pencil(places);
  for (let place = 0; place < SIDE * SIDE; place++) {
    const mix = [0, 1, 2].map((c) =>
      Math.round(0.45 * COLORS.reduce((sum, color, arm) => sum + guess[3 * place + arm] * color[c], 0)),
    );
    dots.fillStyle = `rgb(${mix[0]}, ${mix[1]}, ${mix[2]})`;
    dots.fillRect(place % SIDE, Math.floor(place / SIDE), 1, 1);
  }
  map.clearRect(0, 0, hidden.width, hidden.height);
  map.drawImage(places, 0, 0, SIZE, SIZE);
  drawPoints();
  losses.push(loss);
  drawLoss(step);
  show();
}

function show(): void {
  const screen = pencil(chart);
  screen.globalCompositeOperation = "copy";
  screen.drawImage(hidden, 0, 0);
}

function drawPoints(): void {
  for (let i = 0; i < xs.length; i++) {
    const [r, g, b] = COLORS[arms[i]];
    map.fillStyle = `rgb(${r}, ${g}, ${b})`;
    map.beginPath();
    map.arc(((xs[i] + 1.1) / 2.2) * SIZE, ((ys[i] + 1.1) / 2.2) * SIZE, 3.5, 0, 2 * Math.PI);
    map.fill();
  }
}

function drawLoss(step: number): void {
  map.strokeStyle = "#6c8aff";
  map.lineWidth = 2;
  map.beginPath();
  losses.forEach((loss, i) => map.lineTo((i / 60) * SIZE, SIZE + 104 - Math.min(loss, 1.2) * 80));
  map.stroke();
  map.fillStyle = "#fff";
  map.font = "13px sans-serif";
  map.fillText(`step ${step}   loss ${losses[losses.length - 1].toFixed(4)}`, 8, SIZE + 16);
}
