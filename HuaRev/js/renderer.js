import { mat4 } from './math.js';
import { ENEMY_TYPES } from './level.js';
import {
  FLOATS_PER_VERTEX,
  buildPortalQuad,
  buildSectorMesh,
  portalCorners,
} from './geometry.js';

const MAX_PORTAL_DEPTH = 8;
const PORTAL_ROOT_DISTANCE = 2.5;
const PORTAL_CONSERVATIVE_DISTANCE = 8.0;
const PORTAL_ROOT_MARGIN = 0.2;

const MAIN_VERTEX_SHADER = `#version 300 es
layout(location = 0) in vec3 a_position;
layout(location = 1) in vec3 a_normal;
layout(location = 2) in vec2 a_uv;
layout(location = 3) in float a_layer;
layout(location = 4) in float a_animated;

uniform mat4 u_view_proj;

out vec3 v_world_pos;
out vec3 v_normal;
out vec2 v_uv;
out float v_layer;
out float v_animated;

void main() {
  v_world_pos = a_position;
  v_normal = a_normal;
  v_uv = a_uv;
  v_layer = a_layer;
  v_animated = a_animated;
  gl_Position = u_view_proj * vec4(a_position, 1.0);
}
`;

const MAIN_FRAGMENT_SHADER = `#version 300 es
precision highp float;
precision highp sampler2DArray;

uniform sampler2DArray u_textures;
uniform vec3 u_camera_pos;
uniform vec3 u_fog_color;
uniform float u_fog_density;
uniform float u_time;

in vec3 v_world_pos;
in vec3 v_normal;
in vec2 v_uv;
in float v_layer;
in float v_animated;

out vec4 out_color;

void main() {
  vec2 uv = v_uv;

  // Any texture can opt into water-like UV motion. The texture pack supplies
  // the default for a newly assigned texture; the material can override it.
  if (v_animated > 0.5) {
    uv += vec2(
      sin(uv.y * 6.2831853 + u_time * 0.55),
      cos(uv.x * 6.2831853 + u_time * 0.43)
    ) * 0.048;
  }

  vec4 texel = texture(u_textures, vec3(uv, v_layer));
  vec3 n = normalize(v_normal);
  vec3 view_dir = normalize(u_camera_pos - v_world_pos);
  vec3 light_dir = normalize(vec3(-0.35, 0.86, 0.42));

  float diffuse = max(dot(n, light_dir), 0.0);
  float headlamp = max(dot(n, view_dir), 0.0);
  float light = 0.46 + diffuse * 0.35 + headlamp * 0.19;

  vec3 color = texel.rgb * light;

  // A restrained warm/cool split keeps the flat sector surfaces readable.
  color *= mix(vec3(0.86, 0.91, 1.02), vec3(1.05, 0.98, 0.88), diffuse);

  float distance_to_camera = length(u_camera_pos - v_world_pos);
  float fog = 1.0 - exp(-u_fog_density * u_fog_density * distance_to_camera * distance_to_camera);
  color = mix(color, u_fog_color, clamp(fog, 0.0, 1.0));

  out_color = vec4(color, 1.0);
}
`;

const PORTAL_VERTEX_SHADER = `#version 300 es
layout(location = 0) in vec3 a_position;
uniform mat4 u_view_proj;
void main() {
  gl_Position = u_view_proj * vec4(a_position, 1.0);
}
`;

const PORTAL_FRAGMENT_SHADER = `#version 300 es
precision highp float;
out vec4 out_color;
void main() {
  out_color = vec4(0.0, 0.0, 0.0, 1.0);
}
`;

const PANORAMA_VERTEX_SHADER = `#version 300 es
layout(location = 0) in vec3 a_position;
uniform mat4 u_view_proj;
out vec3 v_world_pos;
void main() {
  v_world_pos = a_position;
  gl_Position = u_view_proj * vec4(a_position, 1.0);
}
`;

const PANORAMA_FRAGMENT_SHADER = `#version 300 es
precision highp float;
precision highp samplerCube;

uniform samplerCube u_panorama;
uniform vec3 u_camera_pos;
uniform vec3 u_fog_color;
uniform float u_fog_density;

in vec3 v_world_pos;
out vec4 out_color;

void main() {
  vec3 direction = normalize(v_world_pos - u_camera_pos);
  vec4 texel = texture(u_panorama, direction);
  float distance_to_camera = length(u_camera_pos - v_world_pos);
  float fog = 1.0 - exp(-u_fog_density * u_fog_density * distance_to_camera * distance_to_camera);
  vec3 color = mix(texel.rgb, u_fog_color, clamp(fog, 0.0, 1.0));
  out_color = vec4(color, 1.0);
}
`;

// Editor-only gizmo for sound emitters: a small lit cube. Game mode never
// enables this pass, so the emitter stays invisible while playing.
const EMITTER_VERTEX_SHADER = `#version 300 es
layout(location = 0) in vec3 a_position;
layout(location = 1) in vec3 a_normal;
uniform mat4 u_view_proj;
uniform vec3 u_offset;
uniform vec3 u_scale;
out vec3 v_normal;
void main() {
  v_normal = a_normal;
  gl_Position = u_view_proj * vec4(a_position * u_scale + u_offset, 1.0);
}
`;

const EMITTER_FRAGMENT_SHADER = `#version 300 es
precision highp float;
uniform vec3 u_color;
in vec3 v_normal;
out vec4 out_color;
void main() {
  vec3 n = normalize(v_normal);
  vec3 light_dir = normalize(vec3(-0.42, 0.82, 0.39));
  float diffuse = max(dot(n, light_dir), 0.0);
  float rim = 0.62 + 0.38 * diffuse;
  out_color = vec4(u_color * rim, 1.0);
}
`;

function buildEmitterCube() {
  const faces = [
    { normal: [0, 0, 1], corners: [[-0.5, -0.5, 0.5], [0.5, -0.5, 0.5], [0.5, 0.5, 0.5], [-0.5, 0.5, 0.5]] },
    { normal: [0, 0, -1], corners: [[0.5, -0.5, -0.5], [-0.5, -0.5, -0.5], [-0.5, 0.5, -0.5], [0.5, 0.5, -0.5]] },
    { normal: [1, 0, 0], corners: [[0.5, -0.5, 0.5], [0.5, -0.5, -0.5], [0.5, 0.5, -0.5], [0.5, 0.5, 0.5]] },
    { normal: [-1, 0, 0], corners: [[-0.5, -0.5, -0.5], [-0.5, -0.5, 0.5], [-0.5, 0.5, 0.5], [-0.5, 0.5, -0.5]] },
    { normal: [0, 1, 0], corners: [[-0.5, 0.5, 0.5], [0.5, 0.5, 0.5], [0.5, 0.5, -0.5], [-0.5, 0.5, -0.5]] },
    { normal: [0, -1, 0], corners: [[-0.5, -0.5, -0.5], [0.5, -0.5, -0.5], [0.5, -0.5, 0.5], [-0.5, -0.5, 0.5]] },
  ];
  const order = [0, 1, 2, 0, 2, 3];
  const data = [];
  for (const face of faces) {
    for (const index of order) {
      data.push(...face.corners[index], ...face.normal);
    }
  }
  return new Float32Array(data);
}

function compileShader(gl, type, source) {  const shader = gl.createShader(type);
  if (!shader) throw new Error('WebGL2: не удалось создать шейдер.');
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(shader) || 'Неизвестная ошибка компиляции.';
    gl.deleteShader(shader);
    throw new Error(`Ошибка компиляции шейдера:\n${log}`);
  }
  return shader;
}

function createProgram(gl, vertexSource, fragmentSource) {
  const vertex = compileShader(gl, gl.VERTEX_SHADER, vertexSource);
  const fragment = compileShader(gl, gl.FRAGMENT_SHADER, fragmentSource);
  const program = gl.createProgram();
  if (!program) throw new Error('WebGL2: не удалось создать программу.');
  gl.attachShader(program, vertex);
  gl.attachShader(program, fragment);
  gl.linkProgram(program);
  gl.deleteShader(vertex);
  gl.deleteShader(fragment);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    const log = gl.getProgramInfoLog(program) || 'Неизвестная ошибка линковки.';
    gl.deleteProgram(program);
    throw new Error(`Ошибка линковки шейдерной программы:\n${log}`);
  }
  return program;
}

function collectUniforms(gl, program, names) {
  const result = {};
  for (const name of names) result[name] = gl.getUniformLocation(program, name);
  return result;
}

export class Renderer {
  constructor(canvas, texturePack, panoramaPack, level) {
    this.canvas = canvas;
    this.texturePack = texturePack;
    this.panoramaPack = panoramaPack;
    this.gl = canvas.getContext('webgl2', {
      alpha: false,
      antialias: true,
      depth: true,
      stencil: true,
      premultipliedAlpha: false,
      powerPreference: 'high-performance',
    });
    if (!this.gl) {
      throw new Error('Браузер не поддерживает WebGL 2.0. Включите аппаратное ускорение или обновите браузер.');
    }

    const gl = this.gl;
    this.mainProgram = createProgram(gl, MAIN_VERTEX_SHADER, MAIN_FRAGMENT_SHADER);
    this.portalProgram = createProgram(gl, PORTAL_VERTEX_SHADER, PORTAL_FRAGMENT_SHADER);
    this.panoramaProgram = createProgram(gl, PANORAMA_VERTEX_SHADER, PANORAMA_FRAGMENT_SHADER);
    this.emitterProgram = createProgram(gl, EMITTER_VERTEX_SHADER, EMITTER_FRAGMENT_SHADER);
    this.mainUniforms = collectUniforms(gl, this.mainProgram, [
      'u_view_proj', 'u_textures', 'u_camera_pos', 'u_fog_color',
      'u_fog_density', 'u_time',
    ]);
    this.portalUniforms = collectUniforms(gl, this.portalProgram, ['u_view_proj']);
    this.panoramaUniforms = collectUniforms(gl, this.panoramaProgram, [
      'u_view_proj', 'u_panorama', 'u_camera_pos', 'u_fog_color', 'u_fog_density',
    ]);
    this.emitterUniforms = collectUniforms(gl, this.emitterProgram, [
      'u_view_proj', 'u_offset', 'u_scale', 'u_color',
    ]);
    this.showEmitters = false;
    this.emitterCube = this.createEmitterCubeBuffer();

    this.sectorMeshes = [];
    this.portalMeshes = [];
    this.portalGroups = [];
    this.portalGroupsBySpace = [];
    this.portalQueryStates = new Map();
    this.lastQueryPose = null;
    this.refreshPortalQueries = true;
    this.conservativePortalDraw = false;
    this.dynamicOccludersDirty = false;
    this.stats = {
      drawCalls: 0,
      sceneDraws: 0,
      triangles: 0,
      sectors: 0,
      roots: 0,
      portals: 0,
      culledPortals: 0,
      portalQueries: 0,
      panoramas: 0,
      maxPortalDepth: 0,
    };
    this.width = 1;
    this.height = 1;
    this.contextLost = false;

    this.textureArray = this.createTextureArray(texturePack);
    this.panoramaTextures = this.createPanoramaTextures(panoramaPack);

    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.disable(gl.CULL_FACE);
    gl.disable(gl.BLEND);
    gl.clearColor(0.02, 0.03, 0.035, 1.0);
    gl.clearStencil(0);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);

    this.canvas.addEventListener('webglcontextlost', (event) => {
      event.preventDefault();
      this.contextLost = true;
    });
    this.canvas.addEventListener('webglcontextrestored', () => {
      this.contextLost = false;
    });

    this.buildLevel(level);
  }

  createTextureArray(texturePack) {
    const gl = this.gl;
    const texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, texture);

    const size = texturePack.tileSize;
    const levels = Math.floor(Math.log2(size)) + 1;
    gl.texStorage3D(gl.TEXTURE_2D_ARRAY, levels, gl.RGBA8, size, size, texturePack.layers);

    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    texturePack.images.forEach((textureImage, index) => {
      gl.texSubImage3D(
        gl.TEXTURE_2D_ARRAY,
        0,
        0,
        0,
        index,
        size,
        size,
        1,
        gl.RGBA,
        gl.UNSIGNED_BYTE,
        textureImage.image,
      );
    });
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);

    gl.generateMipmap(gl.TEXTURE_2D_ARRAY);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_BASE_LEVEL, 0);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAX_LEVEL, levels - 1);

    const anisotropy = gl.getExtension('EXT_texture_filter_anisotropic');
    if (anisotropy) {
      const max = gl.getParameter(anisotropy.MAX_TEXTURE_MAX_ANISOTROPY_EXT);
      gl.texParameterf(gl.TEXTURE_2D_ARRAY, anisotropy.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(8, max));
    }

    gl.bindTexture(gl.TEXTURE_2D_ARRAY, null);
    return texture;
  }

  createPanoramaTextures(panoramaPack) {
    const gl = this.gl;
    const result = new Map();
    if (!panoramaPack?.entries) return result;

    const faceTargets = {
      px: gl.TEXTURE_CUBE_MAP_POSITIVE_X,
      nx: gl.TEXTURE_CUBE_MAP_NEGATIVE_X,
      py: gl.TEXTURE_CUBE_MAP_POSITIVE_Y,
      ny: gl.TEXTURE_CUBE_MAP_NEGATIVE_Y,
      pz: gl.TEXTURE_CUBE_MAP_POSITIVE_Z,
      nz: gl.TEXTURE_CUBE_MAP_NEGATIVE_Z,
    };

    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    for (const panorama of panoramaPack.entries) {
      const texture = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_CUBE_MAP, texture);
      for (const [face, target] of Object.entries(faceTargets)) {
        gl.texImage2D(
          target,
          0,
          gl.RGBA,
          gl.RGBA,
          gl.UNSIGNED_BYTE,
          panorama.images[face],
        );
      }
      gl.generateMipmap(gl.TEXTURE_CUBE_MAP);
      gl.texParameteri(gl.TEXTURE_CUBE_MAP, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      gl.texParameteri(gl.TEXTURE_CUBE_MAP, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_CUBE_MAP, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_CUBE_MAP, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_CUBE_MAP, gl.TEXTURE_WRAP_R, gl.CLAMP_TO_EDGE);
      gl.bindTexture(gl.TEXTURE_CUBE_MAP, null);
      result.set(panorama.id, texture);
    }
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    return result;
  }

  createSectorMeshBuffer(built) {
    const gl = this.gl;
    const vao = gl.createVertexArray();
    const buffer = gl.createBuffer();
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, built.vertices, gl.STATIC_DRAW);

    const stride = FLOATS_PER_VERTEX * 4;
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, stride, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 3, gl.FLOAT, false, stride, 3 * 4);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 2, gl.FLOAT, false, stride, 6 * 4);
    gl.enableVertexAttribArray(3);
    gl.vertexAttribPointer(3, 1, gl.FLOAT, false, stride, 8 * 4);
    gl.enableVertexAttribArray(4);
    gl.vertexAttribPointer(4, 1, gl.FLOAT, false, stride, 9 * 4);

    gl.bindVertexArray(null);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
    return {
      vao,
      buffer,
      count: built.vertexCount,
      triangleCount: built.triangleCount,
    };
  }

  drawPanoramaMesh(sectorIndex, camera, level) {
    const mesh = this.sectorMeshes[sectorIndex];
    const sector = level.sectors[sectorIndex];
    const panoramaId = sector?.panorama;
    if (!mesh?.panoramaCount || !panoramaId) return;
    const texture = this.panoramaTextures.get(panoramaId);
    if (!texture) return;
    const gl = this.gl;

    gl.useProgram(this.panoramaProgram);
    gl.uniformMatrix4fv(this.panoramaUniforms.u_view_proj, false, camera.viewProjectionMatrix);
    gl.uniform1i(this.panoramaUniforms.u_panorama, 1);
    gl.uniform3f(
      this.panoramaUniforms.u_camera_pos,
      camera.position[0],
      camera.position[1],
      camera.position[2],
    );
    gl.uniform3f(
      this.panoramaUniforms.u_fog_color,
      level.fog.color[0],
      level.fog.color[1],
      level.fog.color[2],
    );
    gl.uniform1f(this.panoramaUniforms.u_fog_density, level.fog.density);

    gl.enable(gl.CULL_FACE);
    gl.cullFace(gl.BACK);
    gl.frontFace(gl.CCW);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_CUBE_MAP, texture);
    gl.bindVertexArray(mesh.panoramaVao);
    gl.drawArrays(gl.TRIANGLES, 0, mesh.panoramaCount);
    this.stats.drawCalls += 1;
    this.stats.sceneDraws += 1;
    this.stats.panoramas += 1;
    this.stats.triangles += mesh.panoramaTriangles;

    gl.bindVertexArray(null);
    gl.activeTexture(gl.TEXTURE0);
  }

  createEmitterCubeBuffer() {
    const gl = this.gl;
    const vao = gl.createVertexArray();
    const buffer = gl.createBuffer();
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, buildEmitterCube(), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 6 * 4, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 6 * 4, 3 * 4);
    gl.bindVertexArray(null);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
    return { vao, buffer, count: 36 };
  }

  drawEmitters(level, camera) {
    const emitters = level.emitters;
    if (!this.emitterCube || !Array.isArray(emitters) || emitters.length === 0) return;
    const gl = this.gl;
    gl.useProgram(this.emitterProgram);
    gl.uniformMatrix4fv(this.emitterUniforms.u_view_proj, false, camera.viewProjectionMatrix);
    gl.uniform3f(this.emitterUniforms.u_color, 0.72, 0.42, 1.0);
    gl.uniform3f(this.emitterUniforms.u_scale, 0.62, 0.62, 0.62);
    gl.bindVertexArray(this.emitterCube.vao);
    for (const emitter of emitters) {
      gl.uniform3f(this.emitterUniforms.u_offset, emitter.x, emitter.y, emitter.z);
      gl.drawArrays(gl.TRIANGLES, 0, this.emitterCube.count);
    }
    gl.bindVertexArray(null);
  }

  /**
   * Enemy bodies are assembled from a handful of boxes through the same small
   * lit-cube program as the emitter gizmo. `entries` are runtime enemy records
   * from EnemyManager; in the 3D editor the caller passes authored spawns, so
   * placement is visible without starting the game.
   */
  drawEnemies(entries, camera, timeSeconds = 0) {
    if (!this.emitterCube || !Array.isArray(entries) || entries.length === 0) return;
    const gl = this.gl;
    gl.useProgram(this.emitterProgram);
    gl.uniformMatrix4fv(this.emitterUniforms.u_view_proj, false, camera.viewProjectionMatrix);
    gl.bindVertexArray(this.emitterCube.vao);
    for (const entry of entries) {
      if (!entry || entry.dead) continue;
      const spawn = entry.spawn || entry;
      const type = ENEMY_TYPES[spawn.type] || ENEMY_TYPES.sentry;
      const base = type.color;
      const hurt = entry.hurt || 0;
      const attack = entry.attack || 0;
      const flash = Math.max(hurt, attack * 0.7);
      const bodyColor = [
        base[0] + (1 - base[0]) * flash,
        base[1] + (1 - base[1]) * flash * 0.9,
        base[2] + (1 - base[2]) * flash * 0.8,
      ];
      const headColor = [
        bodyColor[0] * 0.78,
        bodyColor[1] * 0.78,
        bodyColor[2] * 0.78,
      ];
      const yaw = entry.yaw || 0;
      const forwardX = Math.sin(yaw);
      const forwardZ = -Math.cos(yaw);
      const rightX = Math.cos(yaw);
      const rightZ = Math.sin(yaw);
      const lunge = attack * 0.2;
      const bob = Math.sin(timeSeconds * 6.2 + (entry.phase || 0)) * 0.025;
      const x = entry.x + forwardX * lunge;
      const z = entry.z + forwardZ * lunge;
      const feet = entry.y;
      const radius = spawn.radius;
      const height = spawn.height;

      const cube = (cx, cy, cz, sx, sy, sz, color) => {
        gl.uniform3f(this.emitterUniforms.u_offset, cx, cy, cz);
        gl.uniform3f(this.emitterUniforms.u_scale, sx, sy, sz);
        gl.uniform3f(this.emitterUniforms.u_color, color[0], color[1], color[2]);
        gl.drawArrays(gl.TRIANGLES, 0, this.emitterCube.count);
      };

      cube(
        x,
        feet + height * 0.38 + bob,
        z,
        radius * 1.5,
        height * 0.56,
        radius * 1.5,
        bodyColor,
      );
      cube(
        x,
        feet + height * 0.8 + bob,
        z,
        radius * 1.02,
        height * 0.28,
        radius * 1.02,
        headColor,
      );

      const eyeY = feet + height * 0.82 + bob;
      const eyeForward = radius * 0.56;
      const eyeSide = radius * 0.34;
      const eyeColor = attack > 0.05 ? [1.0, 0.92, 0.55] : [1.0, 0.32, 0.12];
      for (const side of [-1, 1]) {
        cube(
          x + forwardX * eyeForward + rightX * eyeSide * side,
          eyeY,
          z + forwardZ * eyeForward + rightZ * eyeSide * side,
          radius * 0.2,
          height * 0.075,
          radius * 0.2,
          eyeColor,
        );
      }
    }
    gl.bindVertexArray(null);
  }

  buildLevel(level) {
    const gl = this.gl;
    this.disposeMeshes();

    this.sectorMeshes = level.sectors.map((_, sectorIndex) => {
      const normalBuilt = buildSectorMesh(level, sectorIndex, this.texturePack, 'normal');
      const panoramaBuilt = buildSectorMesh(level, sectorIndex, this.texturePack, 'panorama');
      const normal = this.createSectorMeshBuffer(normalBuilt);
      const panorama = this.createSectorMeshBuffer(panoramaBuilt);
      return {
        vao: normal.vao,
        buffer: normal.buffer,
        count: normal.count,
        triangleCount: normal.triangleCount,
        panoramaVao: panorama.vao,
        panoramaBuffer: panorama.buffer,
        panoramaCount: panorama.count,
        panoramaTriangles: panorama.triangleCount,
        totalTriangleCount: normal.triangleCount + panorama.triangleCount,
        sectorIndex,
      };
    });

    this.portalMeshes = level.portals.map((portal) => {
      const quad = buildPortalQuad(portal);
      const vao = gl.createVertexArray();
      const buffer = gl.createBuffer();
      gl.bindVertexArray(vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.bufferData(gl.ARRAY_BUFFER, quad.positions, gl.STATIC_DRAW);
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 3 * 4, 0);
      gl.bindVertexArray(null);
      gl.bindBuffer(gl.ARRAY_BUFFER, null);
      return { vao, buffer, count: quad.vertexCount, portalIndex: portal.index };
    });

    const groupsByPair = new Map();
    for (const portal of level.portals) {
      const key = portal.spaceA < portal.spaceB
        ? `${portal.spaceA}:${portal.spaceB}`
        : `${portal.spaceB}:${portal.spaceA}`;
      let group = groupsByPair.get(key);
      if (!group) {
        group = {
          key,
          aSpace: portal.spaceA,
          bSpace: portal.spaceB,
          portals: [],
          positions: [],
        };
        groupsByPair.set(key, group);
      }
      group.portals.push(portal);
      const quad = buildPortalQuad(portal);
      group.positions.push(...quad.positions);
    }

    this.portalGroups = [...groupsByPair.values()];
    this.portalGroupsBySpace = level.spaces.map(() => []);
    for (const group of this.portalGroups) {
      const vao = gl.createVertexArray();
      const buffer = gl.createBuffer();
      gl.bindVertexArray(vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(group.positions), gl.STATIC_DRAW);
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 3 * 4, 0);
      gl.bindVertexArray(null);
      gl.bindBuffer(gl.ARRAY_BUFFER, null);
      group.vao = vao;
      group.buffer = buffer;
      group.count = group.positions.length / 3;
      this.portalGroupsBySpace[group.aSpace]?.push({
        group,
        neighbor: group.bSpace,
      });
      this.portalGroupsBySpace[group.bSpace]?.push({
        group,
        neighbor: group.aSpace,
      });
    }

    this.portalQueryStates = new Map();
    this.lastQueryPose = null;
    this.refreshPortalQueries = true;
  }

  disposeMeshes() {
    const gl = this.gl;
    for (const mesh of this.sectorMeshes) {
      gl.deleteVertexArray(mesh.vao);
      gl.deleteBuffer(mesh.buffer);
      if (mesh.panoramaVao) gl.deleteVertexArray(mesh.panoramaVao);
      if (mesh.panoramaBuffer) gl.deleteBuffer(mesh.panoramaBuffer);
    }
    for (const mesh of this.portalMeshes) {
      gl.deleteVertexArray(mesh.vao);
      gl.deleteBuffer(mesh.buffer);
    }
    for (const group of this.portalGroups) {
      if (group.vao) gl.deleteVertexArray(group.vao);
      if (group.buffer) gl.deleteBuffer(group.buffer);
    }
    for (const state of this.portalQueryStates.values()) {
      if (state.query) gl.deleteQuery(state.query);
    }
    this.sectorMeshes = [];
    this.portalMeshes = [];
    this.portalGroups = [];
    this.portalGroupsBySpace = [];
    this.portalQueryStates = new Map();
  }

  resize(width, height, pixelRatio = 1) {
    const renderWidth = Math.max(1, Math.round(width * pixelRatio));
    const renderHeight = Math.max(1, Math.round(height * pixelRatio));
    if (this.canvas.width !== renderWidth || this.canvas.height !== renderHeight) {
      this.canvas.width = renderWidth;
      this.canvas.height = renderHeight;
    }
    this.width = renderWidth;
    this.height = renderHeight;
  }

  getStats() {
    return this.stats;
  }

  render(camera, level, activeSectorIndex, timeSeconds = 0, enemyEntries = null) {
    const gl = this.gl;
    if (this.contextLost) return;
    this.stats = {
      drawCalls: 0,
      sceneDraws: 0,
      triangles: 0,
      sectors: 0,
      roots: 0,
      portals: 0,
      culledPortals: 0,
      portalQueries: 0,
      panoramas: 0,
      maxPortalDepth: 0,
    };
    this.collectPortalQueries();
    this.refreshPortalQueries = this.shouldRefreshPortalQueries(camera)
      || this.dynamicOccludersDirty;
    if (this.refreshPortalQueries) {
      this.lastQueryPose = {
        x: camera.position[0],
        y: camera.position[1],
        z: camera.position[2],
        yaw: camera.yaw,
        pitch: camera.pitch,
      };
    }
    this.dynamicOccludersDirty = false;
    for (const state of this.portalQueryStates.values()) state.queriedThisFrame = false;

    gl.viewport(0, 0, this.width, this.height);
    gl.clearColor(level.fog.color[0], level.fog.color[1], level.fog.color[2], 1.0);
    gl.clearStencil(0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT | gl.STENCIL_BUFFER_BIT);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.depthMask(true);
    gl.disable(gl.CULL_FACE);
    gl.disable(gl.BLEND);
    gl.disable(gl.STENCIL_TEST);
    gl.colorMask(true, true, true, true);

    const aspect = this.width / Math.max(1, this.height);
    // Exact camera-on-portal-plane creates a degenerate near-plane clip for
    // the large floor/ceiling/wall triangles that start on that plane: the
    // GPU drops them and leaves huge black sectors. A sub-millimeter bias into
    // the room the camera is looking at removes the singularity without
    // changing the gameplay camera.
    const renderBias = this.portalPlaneRenderBias(camera, level, activeSectorIndex);
    const originalX = camera.position[0];
    const originalZ = camera.position[2];
    if (renderBias) {
      camera.position[0] += renderBias[0];
      camera.position[2] += renderBias[1];
    }
    camera.updateMatrices(aspect);

    let rootIndex = level.findSectorIndexAt(camera.position[0], camera.position[2]);
    if (rootIndex < 0 && activeSectorIndex >= 0 && activeSectorIndex < level.sectors.length) {
      rootIndex = activeSectorIndex;
    }
    if (rootIndex < 0) {
      rootIndex = level.findNearestSectorIndex(camera.position[0], camera.position[2]);
    }
    if (rootIndex < 0 || !this.sectorMeshes[rootIndex]) {
      if (renderBias) {
        camera.position[0] = originalX;
        camera.position[2] = originalZ;
        camera.updateMatrices(aspect);
      }
      return;
    }

    gl.useProgram(this.mainProgram);
    gl.uniformMatrix4fv(this.mainUniforms.u_view_proj, false, camera.viewProjectionMatrix);
    gl.uniform3f(this.mainUniforms.u_camera_pos, camera.position[0], camera.position[1], camera.position[2]);
    gl.uniform3f(this.mainUniforms.u_fog_color, level.fog.color[0], level.fog.color[1], level.fog.color[2]);
    gl.uniform1f(this.mainUniforms.u_fog_density, level.fog.density);
    gl.uniform1f(this.mainUniforms.u_time, timeSeconds);
    gl.uniform1i(this.mainUniforms.u_textures, 0);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.textureArray);

    // A portal quad becomes sub-pixel or entirely clipped by the near plane
    // exactly while the camera crosses its plane. In that situation stencil
    // rendering cannot cover the adjacent half-space and leaves a large black
    // hole. Promote both spaces touching such a portal to root passes; depth
    // testing then renders them correctly from either side of the plane.
    const rootSpace = level.spaceOfSector[rootIndex];
    const rootSpaces = new Set([rootSpace]);
    let conservativeNearPortal = false;
    for (const portal of level.portals) {
      if (this.cameraNearPortal(portal, camera)) {
        if (portal.spaceA >= 0) rootSpaces.add(portal.spaceA);
        if (portal.spaceB >= 0) rootSpaces.add(portal.spaceB);
      }
      if (this.cameraNearPortal(portal, camera, PORTAL_CONSERVATIVE_DISTANCE)) {
        conservativeNearPortal = true;
      }
    }
    // Near portals a newly exposed opening can be black for one frame because
    // the previous GPU result still says "hidden". On query-refresh frames
    // draw unconfirmed portals of the current root space conservatively. While
    // standing inside a portal opening, extend the same safety to nested
    // portals: both sides of the plane must stay visible.
    this.conservativePortalDraw = conservativeNearPortal && this.refreshPortalQueries;
    this.stats.roots = rootSpaces.size;

    const roots = [...rootSpaces];

    // Draw every promoted root space first. A room group is one space, so all
    // its sectors are rendered together without internal stencil portals.
    for (const spaceIndex of roots) {
      gl.disable(gl.STENCIL_TEST);
      gl.colorMask(true, true, true, true);
      gl.depthMask(true);
      gl.bindVertexArray(null);
      this.drawSpaceNormal(spaceIndex, level);
    }

    // Panoramic materials are normal sector surfaces, but use a cubemap
    // shader. They are a separate pass so a wall/floor/ceiling can mix flat
    // textures and one sector panorama in the same room.
    for (const spaceIndex of roots) {
      gl.disable(gl.STENCIL_TEST);
      gl.colorMask(true, true, true, true);
      gl.depthMask(true);
      this.drawSpacePanorama(spaceIndex, camera, level);
    }

    for (const spaceIndex of roots) {
      gl.clear(gl.STENCIL_BUFFER_BIT);
      gl.disable(gl.STENCIL_TEST);
      gl.colorMask(true, true, true, true);
      gl.depthMask(true);
      this.renderPortals(
        level,
        camera,
        spaceIndex,
        0,
        new Set([spaceIndex]),
        camera.viewProjectionMatrix,
        rootSpaces,
      );
    }

    gl.disable(gl.STENCIL_TEST);
    gl.bindVertexArray(null);

    if (this.showEmitters) {
      gl.disable(gl.STENCIL_TEST);
      gl.enable(gl.DEPTH_TEST);
      gl.colorMask(true, true, true, true);
      gl.depthMask(true);
      this.drawEmitters(level, camera);
    }

    if (Array.isArray(level.enemies) && level.enemies.length > 0) {
      gl.disable(gl.STENCIL_TEST);
      gl.enable(gl.DEPTH_TEST);
      gl.colorMask(true, true, true, true);
      gl.depthMask(true);
      const entries = enemyEntries || level.enemies.map((spawn) => ({
        spawn,
        x: spawn.x,
        y: spawn.y,
        z: spawn.z,
        yaw: spawn.yaw,
        health: spawn.health,
        hurt: 0,
        attack: 0,
        dead: false,
        phase: 0,
      }));
      this.drawEnemies(entries, camera, timeSeconds);
    }

    if (renderBias) {
      camera.position[0] = originalX;
      camera.position[2] = originalZ;
      camera.updateMatrices(aspect);
    }
  }

  portalPlaneRenderBias(camera, level, activeSectorIndex) {
    const cx = camera.position[0];
    const cy = camera.position[1];
    const cz = camera.position[2];
    const forwardX = Math.sin(camera.yaw) * Math.cos(camera.pitch);
    const forwardZ = -Math.cos(camera.yaw) * Math.cos(camera.pitch);

    for (const portal of level.portals) {
      const ex = portal.x2 - portal.x1;
      const ez = portal.z2 - portal.z1;
      const lengthSq = ex * ex + ez * ez;
      if (lengthSq < 1e-8) continue;
      const t = ((cx - portal.x1) * ex + (cz - portal.z1) * ez) / lengthSq;
      if (t < -1e-5 || t > 1 + 1e-5) continue;
      if (cy < portal.floorHeight - 0.05 || cy > portal.ceilingHeight + 0.05) continue;

      const length = Math.sqrt(lengthSq);
      const nx = -ez / length;
      const nz = ex / length;
      const signedDistance = (cx - portal.x1) * nx + (cz - portal.z1) * nz;
      if (Math.abs(signedDistance) > 1e-4) continue;

      // Push to 1 mm on the side the camera is already on. If the camera is
      // exactly on the plane, use the look direction. This avoids teleporting
      // across the plane while the camera jitters around the threshold.
      let side;
      if (Math.abs(signedDistance) > 1e-9) {
        side = signedDistance > 0 ? 1 : -1;
      } else {
        let direction = forwardX * nx + forwardZ * nz;
        if (Math.abs(direction) < 1e-4) {
          if (activeSectorIndex === portal.aIndex) direction = -1;
          else if (activeSectorIndex === portal.bIndex) direction = 1;
          else direction = 1;
        }
        side = direction >= 0 ? 1 : -1;
      }
      const shift = side * 0.001 - signedDistance;
      return [nx * shift, nz * shift];
    }
    return null;
  }

  /**
   * Call from a future entity pass when a monster or other animated occluder
   * moves, so GPU portal queries are refreshed even with a static camera.
   */
  markDynamicOccludersDirty() {
    this.dynamicOccludersDirty = true;
  }

  shouldRefreshPortalQueries(camera) {
    const pose = this.lastQueryPose;
    if (!pose) return true;
    const dx = camera.position[0] - pose.x;
    const dy = camera.position[1] - pose.y;
    const dz = camera.position[2] - pose.z;
    const movedEnough = dx * dx + dy * dy + dz * dz > 0.05 * 0.05;
    const rotatedEnough = Math.abs(camera.yaw - pose.yaw) > 0.008
      || Math.abs(camera.pitch - pose.pitch) > 0.008;
    return movedEnough || rotatedEnough;
  }

  collectPortalQueries() {
    const gl = this.gl;
    for (const state of this.portalQueryStates.values()) {
      if (!state.pending) continue;
      if (!gl.getQueryParameter(state.query, gl.QUERY_RESULT_AVAILABLE)) continue;
      state.visible = Boolean(gl.getQueryParameter(state.query, gl.QUERY_RESULT));
      state.pending = false;
    }
  }

  getPortalGroupQueryState(key) {
    let state = this.portalQueryStates.get(key);
    if (!state) {
      state = {
        query: this.gl.createQuery(),
        pending: false,
        visible: null,
        queriedThisFrame: false,
      };
      this.portalQueryStates.set(key, state);
    }
    return state;
  }

  issuePortalGroupQuery(group, viewProjection, queryKey) {
    const state = this.getPortalGroupQueryState(queryKey);
    if (state.pending || state.queriedThisFrame) return;
    const gl = this.gl;

    // Portal quads are screenspace apertures and are intentionally visible
    // from both sides; only room surfaces are back-face culled.
    gl.disable(gl.CULL_FACE);
    gl.disable(gl.STENCIL_TEST);
    gl.colorMask(false, false, false, false);
    gl.depthMask(false);
    gl.useProgram(this.portalProgram);
    gl.uniformMatrix4fv(this.portalUniforms.u_view_proj, false, viewProjection);
    gl.bindVertexArray(group.vao);
    gl.beginQuery(gl.ANY_SAMPLES_PASSED, state.query);
    gl.drawArrays(gl.TRIANGLES, 0, group.count);
    gl.endQuery(gl.ANY_SAMPLES_PASSED);
    state.pending = true;
    state.queriedThisFrame = true;
    this.stats.drawCalls += 1;
    this.stats.portalQueries += 1;

    gl.colorMask(true, true, true, true);
    gl.depthMask(true);
    gl.bindVertexArray(null);
  }

  renderPortals(level, camera, spaceIndex, depth, path, viewProjection, rootSpaces = null, pathKey = `root:${spaceIndex}`) {
    if (depth >= MAX_PORTAL_DEPTH) return;
    const groups = this.portalGroupsBySpace[spaceIndex] || [];
    if (groups.length === 0) return;

    const gl = this.gl;
    const sorted = groups
      .map(({ group, neighbor }) => {
        let distance = Infinity;
        for (const portal of group.portals) {
          const cx = (portal.x1 + portal.x2) * 0.5;
          const cz = (portal.z1 + portal.z2) * 0.5;
          distance = Math.min(distance, Math.hypot(cx - camera.position[0], cz - camera.position[2]));
        }
        return { group, neighbor, distance };
      })
      .sort((a, b) => a.distance - b.distance);

    for (const { group, neighbor } of sorted) {
      if (neighbor < 0 || path.has(neighbor)) continue;
      if (rootSpaces?.has(neighbor)) continue;
      const visiblePortals = group.portals.filter((portal) => this.portalInFrustum(portal, viewProjection));
      if (visiblePortals.length === 0) {
        this.stats.culledPortals += 1;
        continue;
      }

      const queryKey = `${pathKey}/${group.key}`;
      const queryState = this.getPortalGroupQueryState(queryKey);
      const previous = queryState.visible ?? null;
      // WebGL2 exposes occlusion results only on the next main-loop turn.
      // Use the previous GPU pixel result even while the camera moves: a
      // newly exposed group may be black for one frame, but no hidden room
      // is ever rendered just because its result is stale.
      const nearCenter = visiblePortals.some((portal) => this.portalNearViewCenter(portal, viewProjection));
      const conservativePortal = previous === false && depth === 0 && (
        this.conservativePortalDraw
        || (this.refreshPortalQueries && nearCenter)
      );
      const shouldDraw = previous !== false || conservativePortal;
      if (this.refreshPortalQueries || previous === null) {
        this.issuePortalGroupQuery(group, viewProjection, queryKey);
      }
      if (!shouldDraw) {
        this.stats.culledPortals += 1;
        continue;
      }

      // All portals between this pair of sectors are merged into one VAO and
      // marked with one stencil draw. The neighbor is then rendered once for
      // the union of their openings and recursed into once.
      gl.disable(gl.CULL_FACE);
      gl.enable(gl.STENCIL_TEST);
      gl.stencilMask(0xff);
      gl.stencilFunc(gl.EQUAL, depth, 0xff);
      gl.stencilOp(gl.KEEP, gl.KEEP, gl.INCR);

      gl.useProgram(this.portalProgram);
      gl.uniformMatrix4fv(this.portalUniforms.u_view_proj, false, viewProjection);
      gl.colorMask(false, false, false, false);
      gl.depthMask(false);
      gl.bindVertexArray(group.vao);
      gl.drawArrays(gl.TRIANGLES, 0, group.count);
      this.stats.drawCalls += 1;
      this.stats.sceneDraws += 1;

      gl.colorMask(true, true, true, true);
      gl.depthMask(true);
      gl.stencilFunc(gl.EQUAL, depth + 1, 0xff);
      gl.stencilOp(gl.KEEP, gl.KEEP, gl.KEEP);

      gl.useProgram(this.mainProgram);
      gl.uniformMatrix4fv(this.mainUniforms.u_view_proj, false, camera.viewProjectionMatrix);
      gl.bindVertexArray(null);

      this.drawSpace(neighbor, camera, level);
      this.stats.portals += 1;
      this.stats.maxPortalDepth = Math.max(this.stats.maxPortalDepth, depth + 1);

      path.add(neighbor);
      this.renderPortals(
        level,
        camera,
        neighbor,
        depth + 1,
        path,
        viewProjection,
        rootSpaces,
        queryKey,
      );
      path.delete(neighbor);
    }
  }

  drawSpaceNormal(spaceIndex, level) {
    const space = level.spaces[spaceIndex];
    if (!space) return;
    for (const sectorIndex of space.sectors) {
      this.drawSectorMesh(sectorIndex);
      this.stats.sectors += 1;
    }
  }

  drawSpacePanorama(spaceIndex, camera, level) {
    const space = level.spaces[spaceIndex];
    if (!space) return;
    for (const sectorIndex of space.sectors) {
      this.drawPanoramaMesh(sectorIndex, camera, level);
    }
  }

  drawSpace(spaceIndex, camera, level) {
    this.drawSpaceNormal(spaceIndex, level);
    this.drawSpacePanorama(spaceIndex, camera, level);
  }

  drawSectorMesh(index) {
    const mesh = this.sectorMeshes[index];
    if (!mesh || mesh.count === 0) return;
    const gl = this.gl;
    gl.enable(gl.CULL_FACE);
    gl.cullFace(gl.BACK);
    gl.frontFace(gl.CCW);
    gl.bindVertexArray(mesh.vao);
    gl.drawArrays(gl.TRIANGLES, 0, mesh.count);
    this.stats.drawCalls += 1;
    this.stats.sceneDraws += 1;
    this.stats.triangles += mesh.triangleCount;
  }

  cameraNearPortal(portal, camera, distance = PORTAL_ROOT_DISTANCE) {
    const ex = portal.x2 - portal.x1;
    const ez = portal.z2 - portal.z1;
    const lengthSq = ex * ex + ez * ez;
    if (lengthSq < 1e-8) return false;

    const cameraX = camera.position[0];
    const cameraY = camera.position[1];
    const cameraZ = camera.position[2];

    if (cameraY < portal.floorHeight - PORTAL_ROOT_MARGIN
      || cameraY > portal.ceilingHeight + PORTAL_ROOT_MARGIN) {
      return false;
    }

    const t = ((cameraX - portal.x1) * ex + (cameraZ - portal.z1) * ez) / lengthSq;
    const margin = PORTAL_ROOT_MARGIN / Math.sqrt(lengthSq);
    if (t < -margin || t > 1 + margin) return false;

    const length = Math.sqrt(lengthSq);
    const nx = -ez / length;
    const nz = ex / length;
    const signedDistance = (cameraX - portal.x1) * nx + (cameraZ - portal.z1) * nz;
    return Math.abs(signedDistance) <= distance;
  }

  portalNearViewCenter(portal, viewProjection, margin = 0.25) {
    const corners = portalCorners(portal);
    const clip = [0, 0, 0, 0];
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    let anyInFront = false;
    for (const corner of corners) {
      mat4.transformPoint(clip, viewProjection, corner);
      if (clip[3] <= 1e-5) continue;
      anyInFront = true;
      const x = clip[0] / clip[3];
      const y = clip[1] / clip[3];
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      minY = Math.min(minY, y);
      maxY = Math.max(maxY, y);
    }
    if (!anyInFront) return false;
    return minX <= margin && maxX >= -margin && minY <= margin && maxY >= -margin;
  }

  portalInFrustum(portal, viewProjection) {
    const corners = portalCorners(portal);
    const clip = [0, 0, 0, 0];
    let frontCount = 0;
    let behindCount = 0;
    let allLeft = true;
    let allRight = true;
    let allTop = true;
    let allBottom = true;

    for (const corner of corners) {
      mat4.transformPoint(clip, viewProjection, corner);
      if (clip[3] <= 1e-5) {
        behindCount += 1;
        continue;
      }
      frontCount += 1;
      const x = clip[0] / clip[3];
      const y = clip[1] / clip[3];
      if (x >= -1.04) allLeft = false;
      if (x <= 1.04) allRight = false;
      if (y >= -1.04) allBottom = false;
      if (y <= 1.04) allTop = false;
    }

    if (frontCount === 0) return false;
    // A wide portal very close to the camera can have one or two corners
    // behind the eye while still covering most of the screen. Corner
    // classification would then wrongly put all remaining corners on one
    // side and cull the portal. Let the GPU query decide in that case.
    if (behindCount > 0) return true;
    return !(allLeft || allRight || allTop || allBottom);
  }


}
