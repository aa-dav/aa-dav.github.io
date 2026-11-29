import { mat4 } from './math.js';
import {
  FLOATS_PER_VERTEX,
  buildPortalQuad,
  buildSectorMesh,
  portalCorners,
} from './geometry.js';

const MAX_PORTAL_DEPTH = 8;
const PORTAL_ROOT_DISTANCE = 0.75;
const PORTAL_ROOT_MARGIN = 0.2;

const MAIN_VERTEX_SHADER = `#version 300 es
layout(location = 0) in vec3 a_position;
layout(location = 1) in vec3 a_normal;
layout(location = 2) in vec2 a_uv;
layout(location = 3) in float a_layer;

uniform mat4 u_view_proj;

out vec3 v_world_pos;
out vec3 v_normal;
out vec2 v_uv;
out float v_layer;

void main() {
  v_world_pos = a_position;
  v_normal = a_normal;
  v_uv = a_uv;
  v_layer = a_layer;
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
uniform float u_water_layer;

in vec3 v_world_pos;
in vec3 v_normal;
in vec2 v_uv;
in float v_layer;

out vec4 out_color;

void main() {
  vec2 uv = v_uv;

  // The water layer is animated in UV space, so the tile stays seamless.
  if (abs(v_layer - u_water_layer) < 0.5) {
    uv += vec2(
      sin(uv.y * 6.2831853 + u_time * 0.55),
      cos(uv.x * 6.2831853 + u_time * 0.43)
    ) * 0.012;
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

function compileShader(gl, type, source) {
  const shader = gl.createShader(type);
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
  constructor(canvas, texturePack, level) {
    this.canvas = canvas;
    this.texturePack = texturePack;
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
    this.mainUniforms = collectUniforms(gl, this.mainProgram, [
      'u_view_proj', 'u_textures', 'u_camera_pos', 'u_fog_color',
      'u_fog_density', 'u_time', 'u_water_layer',
    ]);
    this.portalUniforms = collectUniforms(gl, this.portalProgram, ['u_view_proj']);

    this.sectorMeshes = [];
    this.portalMeshes = [];
    this.stats = {
      drawCalls: 0,
      triangles: 0,
      sectors: 0,
      roots: 0,
      portals: 0,
      maxPortalDepth: 0,
    };
    this.width = 1;
    this.height = 1;
    this.contextLost = false;

    this.textureArray = this.createTextureArray(texturePack);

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

  buildLevel(level) {
    const gl = this.gl;
    this.disposeMeshes();

    this.sectorMeshes = level.sectors.map((_, sectorIndex) => {
      const built = buildSectorMesh(level, sectorIndex, this.texturePack);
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

      gl.bindVertexArray(null);
      gl.bindBuffer(gl.ARRAY_BUFFER, null);

      return {
        vao,
        buffer,
        count: built.vertexCount,
        triangleCount: built.triangleCount,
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
  }

  disposeMeshes() {
    const gl = this.gl;
    for (const mesh of this.sectorMeshes) {
      gl.deleteVertexArray(mesh.vao);
      gl.deleteBuffer(mesh.buffer);
    }
    for (const mesh of this.portalMeshes) {
      gl.deleteVertexArray(mesh.vao);
      gl.deleteBuffer(mesh.buffer);
    }
    this.sectorMeshes = [];
    this.portalMeshes = [];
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

  render(camera, level, activeSectorIndex, timeSeconds = 0) {
    const gl = this.gl;
    if (this.contextLost) return;
    this.stats = { drawCalls: 0, triangles: 0, sectors: 0, roots: 0, portals: 0, maxPortalDepth: 0 };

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
    camera.updateMatrices(aspect);

    let rootIndex = level.findSectorIndexAt(camera.position[0], camera.position[2]);
    if (rootIndex < 0 && activeSectorIndex >= 0 && activeSectorIndex < level.sectors.length) {
      rootIndex = activeSectorIndex;
    }
    if (rootIndex < 0) {
      rootIndex = level.findNearestSectorIndex(camera.position[0], camera.position[2]);
    }
    if (rootIndex < 0 || !this.sectorMeshes[rootIndex]) return;

    gl.useProgram(this.mainProgram);
    gl.uniformMatrix4fv(this.mainUniforms.u_view_proj, false, camera.viewProjectionMatrix);
    gl.uniform3f(this.mainUniforms.u_camera_pos, camera.position[0], camera.position[1], camera.position[2]);
    gl.uniform3f(this.mainUniforms.u_fog_color, level.fog.color[0], level.fog.color[1], level.fog.color[2]);
    gl.uniform1f(this.mainUniforms.u_fog_density, level.fog.density);
    gl.uniform1f(this.mainUniforms.u_time, timeSeconds);
    gl.uniform1f(this.mainUniforms.u_water_layer, this.texturePack.getLayer('water'));
    gl.uniform1i(this.mainUniforms.u_textures, 0);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.textureArray);

    // A portal quad becomes sub-pixel or entirely clipped by the near plane
    // exactly while the camera crosses its plane. In that situation stencil
    // rendering cannot cover the adjacent half-space and leaves a large black
    // hole. Promote both rooms touching such a portal to root passes; depth
    // testing then renders them correctly from either side of the plane.
    const rootSectors = new Set([rootIndex]);
    for (const portal of level.portals) {
      if (!this.cameraNearPortal(portal, camera)) continue;
      if (portal.aIndex >= 0) rootSectors.add(portal.aIndex);
      if (portal.bIndex >= 0) rootSectors.add(portal.bIndex);
    }
    this.stats.roots = rootSectors.size;

    const roots = [...rootSectors];
    roots.forEach((sectorIndex, rootPass) => {
      if (rootPass > 0) {
        gl.clear(gl.STENCIL_BUFFER_BIT);
      }
      gl.disable(gl.STENCIL_TEST);
      gl.colorMask(true, true, true, true);
      gl.depthMask(true);
      gl.bindVertexArray(null);

      this.drawSectorMesh(sectorIndex);
      this.stats.sectors += 1;
      this.renderPortals(
        level,
        camera,
        sectorIndex,
        0,
        new Set([sectorIndex]),
        camera.viewProjectionMatrix,
        rootSectors,
      );
    });

    gl.disable(gl.STENCIL_TEST);
    gl.bindVertexArray(null);
  }

  renderPortals(level, camera, sectorIndex, depth, path, viewProjection, rootSectors = null) {
    if (depth >= MAX_PORTAL_DEPTH) return;
    const portals = level.portalsBySector[sectorIndex] || [];
    if (portals.length === 0) return;

    const gl = this.gl;
    const sorted = portals
      .map((portal) => {
        const cx = (portal.x1 + portal.x2) * 0.5;
        const cz = (portal.z1 + portal.z2) * 0.5;
        return {
          portal,
          distance: Math.hypot(cx - camera.position[0], cz - camera.position[2]),
        };
      })
      .sort((a, b) => a.distance - b.distance);

    for (const { portal } of sorted) {
      const neighbor = level.getOtherSide(portal, sectorIndex);
      if (neighbor < 0 || path.has(neighbor)) continue;
      if (rootSectors?.has(neighbor)) continue;
      if (!this.portalVisible(portal, viewProjection)) continue;

      const portalMesh = this.portalMeshes[portal.index];
      if (!portalMesh) continue;

      // Mark the portal opening with stencil value depth+1. The test requires
      // the parent sector's stencil value, so nested portals are naturally
      // clipped by every portal on the path from the camera.
      gl.enable(gl.STENCIL_TEST);
      gl.stencilMask(0xff);
      gl.stencilFunc(gl.EQUAL, depth, 0xff);
      gl.stencilOp(gl.KEEP, gl.KEEP, gl.INCR);

      gl.useProgram(this.portalProgram);
      gl.uniformMatrix4fv(this.portalUniforms.u_view_proj, false, viewProjection);
      gl.colorMask(false, false, false, false);
      gl.depthMask(false);
      gl.bindVertexArray(portalMesh.vao);
      gl.drawArrays(gl.TRIANGLES, 0, portalMesh.count);
      this.stats.drawCalls += 1;

      gl.colorMask(true, true, true, true);
      gl.depthMask(true);
      gl.stencilFunc(gl.EQUAL, depth + 1, 0xff);
      gl.stencilOp(gl.KEEP, gl.KEEP, gl.KEEP);

      gl.useProgram(this.mainProgram);
      gl.uniformMatrix4fv(this.mainUniforms.u_view_proj, false, camera.viewProjectionMatrix);
      gl.bindVertexArray(null);

      this.drawSectorMesh(neighbor);
      this.stats.sectors += 1;
      this.stats.portals += 1;
      this.stats.maxPortalDepth = Math.max(this.stats.maxPortalDepth, depth + 1);

      path.add(neighbor);
      this.renderPortals(level, camera, neighbor, depth + 1, path, viewProjection, rootSectors);
      path.delete(neighbor);
    }
  }

  drawSectorMesh(index) {
    const mesh = this.sectorMeshes[index];
    if (!mesh || mesh.count === 0) return;
    const gl = this.gl;
    gl.bindVertexArray(mesh.vao);
    gl.drawArrays(gl.TRIANGLES, 0, mesh.count);
    this.stats.drawCalls += 1;
    this.stats.triangles += mesh.triangleCount;
  }

  cameraNearPortal(portal, camera) {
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
    return Math.abs(signedDistance) <= PORTAL_ROOT_DISTANCE;
  }

  portalVisible(portal, viewProjection) {
    const corners = portalCorners(portal);
    const clip = [0, 0, 0, 0];
    let anyInFront = false;
    let allLeft = true;
    let allRight = true;
    let allTop = true;
    let allBottom = true;

    for (const corner of corners) {
      mat4.transformPoint(clip, viewProjection, corner);
      if (clip[3] <= 1e-5) continue;
      anyInFront = true;
      const x = clip[0] / clip[3];
      const y = clip[1] / clip[3];
      if (x >= -1.04) allLeft = false;
      if (x <= 1.04) allRight = false;
      if (y >= -1.04) allBottom = false;
      if (y <= 1.04) allTop = false;
    }

    if (!anyInFront) return false;
    return !(allLeft || allRight || allTop || allBottom);
  }
}
