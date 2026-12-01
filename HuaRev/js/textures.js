/**
 * Loads the generated texture pack. The renderer uploads all eight 64x64
 * images into a single WebGL2 TEXTURE_2D_ARRAY, so every sector can be drawn
 * with a single texture bind and one draw call.
 */
export async function loadTexturePack(basePath = 'data/textures/', onProgress = null) {
  const manifestUrl = `${basePath}manifest.json`;
  const response = await fetch(manifestUrl, { cache: 'no-cache' });
  if (!response.ok) {
    throw new Error(`Не удалось загрузить ${manifestUrl}: HTTP ${response.status}`);
  }
  const manifest = await response.json();
  if (!manifest || !Array.isArray(manifest.textures) || manifest.textures.length === 0) {
    throw new Error('manifest.json текстурного пака пуст или повреждён.');
  }

  const tileSize = manifest.tileSize || 64;
  const byId = new Map();
  let completed = 0;

  const images = await Promise.all(manifest.textures.map(async (texture, index) => {
    const url = `${basePath}${texture.file}`;
    const image = await loadImage(url);
    if (image.naturalWidth !== tileSize || image.naturalHeight !== tileSize) {
      throw new Error(`Текстура ${texture.id}: ожидалось ${tileSize}×${tileSize}, получено ${image.naturalWidth}×${image.naturalHeight}.`);
    }
    completed += 1;
    if (onProgress) onProgress(completed, manifest.textures.length, texture.id);

    const entry = {
      ...texture,
      index,
      image,
      worldScale: Number.isFinite(texture.worldScale) ? texture.worldScale : 2.5,
      animated: Boolean(texture.animated),
    };
    byId.set(texture.id, entry);
    return entry;
  }));

  return {
    manifest,
    images,
    byId,
    tileSize,
    layers: manifest.textures.length,
    get(id) {
      return byId.get(id) || null;
    },
    getLayer(id) {
      return byId.has(id) ? byId.get(id).index : 0;
    },
    getWorldScale(id) {
      return byId.get(id)?.worldScale || 2.5;
    },
  };
}

function loadImage(url) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.decoding = 'async';
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error(`Не удалось загрузить изображение ${url}`));
    image.src = url;
  });
}
