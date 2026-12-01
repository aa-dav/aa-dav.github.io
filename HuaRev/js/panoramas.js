/**
 * Loads the cubemap panorama pack. Each panorama has six 512x512 faces and a
 * small equirectangular preview used by the texture picker.
 */
export async function loadPanoramaPack(basePath = 'data/panoramas/', onProgress = null) {
  const manifestUrl = `${basePath}manifest.json`;
  const response = await fetch(manifestUrl, { cache: 'no-cache' });
  if (!response.ok) {
    throw new Error(`Не удалось загрузить ${manifestUrl}: HTTP ${response.status}`);
  }
  const manifest = await response.json();
  if (!manifest || !Array.isArray(manifest.panoramas) || manifest.panoramas.length === 0) {
    throw new Error('manifest.json панорам пуст или повреждён.');
  }

  const faceSize = Number(manifest.faceSize) || 512;
  const byId = new Map();
  const total = manifest.panoramas.length * 7;
  let completed = 0;
  const faces = ['px', 'nx', 'py', 'ny', 'pz', 'nz'];

  const entries = await Promise.all(manifest.panoramas.map(async (panorama) => {
    const images = {};
    for (const face of faces) {
      const file = panorama.faces?.[face];
      if (!file) throw new Error(`Панорама ${panorama.id}: отсутствует грань ${face}.`);
      const image = await loadImage(`${basePath}${file}`);
      if (image.naturalWidth !== faceSize || image.naturalHeight !== faceSize) {
        throw new Error(`Панорама ${panorama.id}/${face}: ожидалось ${faceSize}×${faceSize}, получено ${image.naturalWidth}×${image.naturalHeight}.`);
      }
      images[face] = image;
      completed += 1;
      if (onProgress) onProgress(completed, total, panorama.id);
    }

    const preview = panorama.preview ? await loadImage(`${basePath}${panorama.preview}`) : null;
    completed += 1;
    if (onProgress) onProgress(completed, total, panorama.id);

    const entry = {
      ...panorama,
      images,
      preview,
      previewUrl: preview ? `${basePath}${panorama.preview}` : '',
    };
    byId.set(panorama.id, entry);
    return entry;
  }));

  return {
    manifest,
    entries,
    faceSize,
    get(id) {
      return byId.get(id) || null;
    },
    getPreviewUrl(id) {
      return byId.get(id)?.previewUrl || '';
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
