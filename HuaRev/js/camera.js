import { clamp, damp, DEG2RAD, mat4, vec3 } from './math.js';

const UP = vec3.create(0, 1, 0);
const FORWARD = vec3.create();
const RIGHT = vec3.create();
const TARGET = vec3.create();
const WISH = vec3.create();
const TEMP = vec3.create();

export class FlyCamera {
  constructor(options = {}) {
    const position = options.position || [0, 1.65, 0];
    this.position = vec3.create(position[0], position[1], position[2]);
    this.velocity = vec3.create(0, 0, 0);
    this.yaw = options.yaw ?? 0;
    this.pitch = options.pitch ?? 0;
    this.fov = (options.fov ?? 74) * DEG2RAD;
    this.near = options.near ?? 0.04;
    this.far = options.far ?? 400;
    this.speed = options.speed ?? 6.2;
    this.boost = options.boost ?? 2.8;
    this.mouseSensitivity = options.mouseSensitivity ?? 0.0022;
    this.viewMatrix = mat4.create();
    this.projectionMatrix = mat4.create();
    this.viewProjectionMatrix = mat4.create();
  }

  setPose(position, yaw, pitch) {
    vec3.set(this.position, position[0], position[1], position[2]);
    this.yaw = yaw ?? 0;
    this.pitch = pitch ?? 0;
    vec3.set(this.velocity, 0, 0, 0);
    this.updateMatrices(1);
  }

  applyMouse(dx, dy) {
    this.yaw += dx * this.mouseSensitivity;
    this.pitch -= dy * this.mouseSensitivity;
    this.pitch = clamp(this.pitch, -1.52, 1.52);
  }

  update(dt, input, enabled = true) {
    if (input) {
      const mouse = input.consumeMouse();
      if (enabled && (mouse.dx !== 0 || mouse.dy !== 0)) {
        this.applyMouse(mouse.dx, mouse.dy);
      }
    }

    this.getForward(FORWARD);
    this.getRight(RIGHT);
    vec3.set(WISH, 0, 0, 0);

    if (enabled && input) {
      if (input.isDown('KeyW')) {
        vec3.addScaled(WISH, WISH, FORWARD, 1);
      }
      if (input.isDown('KeyS')) {
        vec3.addScaled(WISH, WISH, FORWARD, -1);
      }
      if (input.isDown('KeyD')) {
        vec3.addScaled(WISH, WISH, RIGHT, 1);
      }
      if (input.isDown('KeyA')) {
        vec3.addScaled(WISH, WISH, RIGHT, -1);
      }
      if (input.isDown('Space')) {
        WISH[1] += 1;
      }
      if (input.isDown('KeyC') || input.isDown('ControlLeft') || input.isDown('ControlRight')) {
        WISH[1] -= 1;
      }
    }

    const wishLength = Math.hypot(WISH[0], WISH[1], WISH[2]);
    if (wishLength > 1e-5) {
      const boost = input && (input.isDown('ShiftLeft') || input.isDown('ShiftRight')) ? this.boost : 1;
      const factor = (this.speed * boost) / wishLength;
      WISH[0] *= factor;
      WISH[1] *= factor;
      WISH[2] *= factor;
    }

    vec3.copy(TEMP, this.velocity);
    const smoothing = wishLength > 1e-5 ? 13 : 18;
    TEMP[0] = damp(TEMP[0], WISH[0], smoothing, dt);
    TEMP[1] = damp(TEMP[1], WISH[1], smoothing, dt);
    TEMP[2] = damp(TEMP[2], WISH[2], smoothing, dt);
    vec3.copy(this.velocity, TEMP);
    vec3.addScaled(this.position, this.position, this.velocity, dt);

    this.updateMatrices(1);
  }

  updateMatrices(aspect) {
    this.getForward(FORWARD);
    vec3.addScaled(TARGET, this.position, FORWARD, 1);
    mat4.lookAt(this.viewMatrix, this.position, TARGET, UP);
    mat4.perspective(this.projectionMatrix, this.fov, aspect, this.near, this.far);
    mat4.multiply(this.viewProjectionMatrix, this.projectionMatrix, this.viewMatrix);
  }

  getForward(out = vec3.create()) {
    const cosPitch = Math.cos(this.pitch);
    out[0] = Math.sin(this.yaw) * cosPitch;
    out[1] = Math.sin(this.pitch);
    out[2] = -Math.cos(this.yaw) * cosPitch;
    return out;
  }

  getRight(out = vec3.create()) {
    out[0] = Math.cos(this.yaw);
    out[1] = 0;
    out[2] = Math.sin(this.yaw);
    return out;
  }
}
