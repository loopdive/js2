// A camera on a sphere around the middle of the scene, and the matrices that WebGPU takes, column by column.

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a) => a.map((value) => value / Math.hypot(...a));

export function product(a, b) {
  const cell = (index) => [0, 1, 2, 3].reduce((sum, k) => sum + a[k * 4 + (index % 4)] * b[(index >> 2) * 4 + k], 0);
  return Array.from({ length: 16 }, (_, index) => cell(index));
}

/** The view from `eye` to the middle. */
export function viewFrom(eye) {
  const back = unit(eye);
  const right = unit(cross([0, 1, 0], back));
  const up = cross(back, right);
  const axes = [0, 1, 2].flatMap((axis) => [right[axis], up[axis], back[axis], 0]);
  return { right, up, back, matrix: [...axes, -dot(right, eye), -dot(up, eye), -dot(back, eye), 1] };
}

const NEAR = 0.1;
const FAR = 100;
const FOCUS = 1 / Math.tan((45 * Math.PI) / 360);

export class Camera {
  yaw = 0.6;
  pitch = 0.45;
  distance = 13;

  turn(x, y) {
    this.yaw += x;
    this.pitch = Math.min(1.5, Math.max(-1.5, this.pitch + y));
  }

  zoom(factor) {
    this.distance = Math.min(40, Math.max(3, this.distance * factor));
  }

  look(aspect) {
    const { yaw, pitch, distance } = this;
    const eye = [Math.cos(pitch) * Math.sin(yaw), Math.sin(pitch), Math.cos(pitch) * Math.cos(yaw)];
    this.eye = eye.map((value) => value * distance);
    this.view = viewFrom(this.eye);
    // A narrow picture keeps the width of the scene.
    this.focus = FOCUS * Math.min(1, aspect);
    this.aspect = aspect;
    const depth = FAR / (NEAR - FAR);
    const lens = [this.focus / aspect, 0, 0, 0, 0, this.focus, 0, 0, 0, 0, depth, -1, 0, 0, depth * NEAR, 0];
    this.matrix = product(lens, this.view.matrix);
    return this.matrix;
  }

  /** Where the point is in the picture, from 0 to 1 in both directions; undefined behind the camera. */
  placeOf([x, y, z]) {
    const at = (row) =>
      dot(
        [0, 1, 2].map((column) => this.matrix[column * 4 + row]),
        [x, y, z],
      ) + this.matrix[12 + row];
    const depth = at(3);
    return depth > NEAR ? [0.5 + at(0) / depth / 2, 0.5 - at(1) / depth / 2] : undefined;
  }

  /** The point behind the place `x`, `y` of the picture, on the plane through the middle that faces the camera, or on the ground. */
  pointAt(x, y, onGround) {
    const { right, up, back } = this.view;
    const across = ((x * 2 - 1) * this.aspect) / this.focus;
    const upward = (1 - y * 2) / this.focus;
    const ray = [0, 1, 2].map((axis) => right[axis] * across + up[axis] * upward - back[axis]);
    const far = onGround && ray[1] < 0 ? -this.eye[1] / ray[1] : this.distance;
    return ray.map((value, axis) => this.eye[axis] + value * far);
  }
}
