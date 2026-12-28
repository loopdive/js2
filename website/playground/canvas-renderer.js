// Project the same frame and labels on browsers without WebGPU. Draw from back to front for occlusion.
const color = (value) => Math.round(255 * Math.sqrt(Math.min(1, Math.max(value, 0))));
const dot = (axis, x, y, z) => axis[0] * x + axis[1] * y + axis[2] * z;

export class CanvasRenderer {
  constructor(canvas) {
    this.context = canvas.getContext("2d", { alpha: false });
  }

  draw({ camera, buffer, count, isBox }) {
    const ctx = this.context;
    const { width, height } = ctx.canvas;
    camera.look(width / height);
    const { right, up, back } = camera.view;
    const data = new Float32Array(buffer);
    const points = [];
    for (let i = 0; i < count * 8; i += 8) {
      const x = data[i],
        y = data[i + 1],
        z = data[i + 2];
      const depth = camera.distance - dot(back, x, y, z);
      if (depth <= 0.1) continue;
      const scale = (camera.focus * height) / (2 * depth);
      const radius = Math.max(0.65, data[i + 3] * scale);
      const px = width / 2 + scale * dot(right, x, y, z);
      const py = height / 2 - scale * dot(up, x, y, z);
      points.push({ i, px, py, radius, depth });
    }
    ctx.fillStyle = "#080d1e";
    ctx.fillRect(0, 0, width, height);
    points.sort((a, b) => b.depth - a.depth);
    for (const { i, px, py, radius: r } of points) {
      const tint = `rgb(${color(data[i + 4])} ${color(data[i + 5])} ${color(data[i + 6])})`;
      ctx.fillStyle = tint;
      if (isBox) {
        ctx.fillRect(px - r, py - r, 2 * r, 2 * r);
        ctx.fillStyle = "rgba(0,0,30,0.28)";
        ctx.fillRect(px - r, py, 2 * r, r);
      } else {
        if (r > 3) {
          const gradient = ctx.createRadialGradient(px - 0.34 * r, py - 0.4 * r, 0, px, py, r);
          gradient.addColorStop(0, "#fff");
          gradient.addColorStop(0.4, tint);
          gradient.addColorStop(1, "#181c32");
          ctx.fillStyle = gradient;
        }
        ctx.beginPath();
        ctx.arc(px, py, r, 0, 2 * Math.PI);
        ctx.fill();
      }
    }
  }
}
