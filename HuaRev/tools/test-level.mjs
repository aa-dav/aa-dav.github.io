/**
 * Minimal single-room fixture used by the browser regression tests. The
 * shipped level can be edited by the user independently of test assumptions.
 */
export const MINIMAL_LEVEL = {
  format: 'huarev-level',
  version: 2,
  name: 'TEST ROOM',
  description: 'Minimal regression fixture.',
  fog: {
    color: [0.023, 0.031, 0.034],
    density: 0.013,
  },
  defaults: {
    floorHeight: 0,
    ceilingHeight: 4,
    floorMaterial: { texture: 'asphalt', scale: 1, offsetU: 0, offsetV: 0, rotation: 0 },
    ceilingMaterial: { texture: 'water', scale: 1, offsetU: 0, offsetV: 0, rotation: 0 },
    wallMaterial: { texture: 'brick_red', scale: 1, offsetU: 0, offsetV: 0, rotation: 0 },
  },
  sectors: [
    {
      id: 'sector-start',
      name: 'TEST ROOM',
      floorHeight: 0,
      ceilingHeight: 4,
      floorMaterial: { texture: 'asphalt', scale: 1, offsetU: 0, offsetV: 0, rotation: 0 },
      ceilingMaterial: { texture: 'water', scale: 1, offsetU: 0, offsetV: 0, rotation: 0 },
      wallMaterials: [
        { texture: 'brick_red', scale: 1, offsetU: 0, offsetV: 0, rotation: 0 },
        { texture: 'brick_red', scale: 1, offsetU: 0, offsetV: 0, rotation: 0 },
        { texture: 'brick_red', scale: 1, offsetU: 0, offsetV: 0, rotation: 0 },
        { texture: 'brick_red', scale: 1, offsetU: 0, offsetV: 0, rotation: 0 },
      ],
      polygon: [[-8, -8], [8, -8], [8, 8], [-8, 8]],
    },
  ],
  player: {
    sector: 'sector-start',
    position: [4.6, 1.65, 5.2],
    yaw: 0.62,
    pitch: -0.03,
  },
};
