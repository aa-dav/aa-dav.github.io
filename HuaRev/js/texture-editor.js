import { clamp } from './math.js';

const SCALE_MIN = 0.05;
const SCALE_MAX = 20;
const OFFSET_LIMIT = 100;
const ROTATION_LIMIT = 1080;

export class TextureEditor {
  constructor({ texturePack, panoramaPack, getLevel, texturePicker, onChange, onOpen, onClose }) {
    this.texturePack = texturePack;
    this.panoramaPack = panoramaPack;
    this.getLevel = getLevel || (() => null);
    this.texturePicker = texturePicker;
    this.onChange = onChange || (() => {});
    this.onOpen = onOpen || (() => {});
    this.onClose = onClose || (() => {});
    this.hit = null;
    this.open = false;

    this.panel = document.getElementById('texture-editor');
    this.dom = {
      target: document.getElementById('texture-target-label'),
      pickerButton: document.getElementById('texture-picker-button'),
      animated: document.getElementById('texture-animated'),
      scale: document.getElementById('texture-scale'),
      offsetU: document.getElementById('texture-offset-u'),
      offsetV: document.getElementById('texture-offset-v'),
      rotation: document.getElementById('texture-rotation'),
      preview: document.getElementById('texture-preview'),
      close: document.getElementById('btn-texture-close'),
      reset: document.getElementById('btn-texture-reset'),
    };

    this.bind();
  }

  bind() {
    this.dom.close.addEventListener('click', () => this.close({ requestLock: true }));
    this.dom.reset.addEventListener('click', () => {
      this.dom.scale.value = '1';
      this.dom.offsetU.value = '0';
      this.dom.offsetV.value = '0';
      this.dom.rotation.value = '0';
      this.applyChanges();
    });

    this.dom.animated.addEventListener('change', () => this.applyChanges());
    this.dom.pickerButton.addEventListener('click', () => {
      if (!this.hit?.material || !this.texturePicker) return;
      const level = this.getLevel();
      const sector = level?.sectors?.[this.hit.sectorIndex];
      this.texturePicker.open({
        title: 'ТЕКСТУРА ПОВЕРХНОСТИ',
        target: `${this.hit.sectorName.toUpperCase()} · ${this.hit.label}`,
        current: this.hit.material.texture,
        panoramaCurrent: sector?.panorama || null,
        initialTab: 'normal',
        allowPanorama: this.hit.surface !== 'polyhedron',
        allowEmptyTexture: true,
        onSelect: (type, id) => {
          if (!this.hit?.material) return;
          const currentLevel = this.getLevel();
          const currentSector = currentLevel?.sectors?.[this.hit.sectorIndex];
          if (type === 'texture') {
            this.hit.material.texture = id;
            this.hit.material.animated = Boolean(this.texturePack.get(id)?.animated);
          } else if (type === 'empty') {
            this.hit.material.texture = null;
            this.hit.material.animated = false;
          } else if (type === 'panorama' && currentSector) {
            currentSector.panorama = id || null;
            this.hit.material.texture = null;
            this.hit.material.animated = false;
          }
          this.syncTextureFields();
          this.applyChanges();
        },
      });
    });
    for (const input of [this.dom.scale, this.dom.offsetU, this.dom.offsetV, this.dom.rotation]) {
      input.addEventListener('input', () => this.applyChanges());
    }

    window.addEventListener('keydown', (event) => {
      if (!this.open) return;
      if (event.code === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        this.close({ requestLock: true });
      }
    }, true);
  }

  isOpen() {
    return this.open;
  }

  openFor(hit) {
    if (!hit || !hit.material) return false;
    this.hit = hit;
    this.open = true;
    document.body.classList.add('is-texture-editing');
    this.panel.setAttribute('aria-hidden', 'false');
    this.dom.target.textContent = `${hit.sectorName.toUpperCase()} · ${hit.label}`;
    this.syncTextureFields();
    this.dom.scale.value = String(Number(hit.material.scale.toFixed(3)));
    this.dom.offsetU.value = String(Number(hit.material.offsetU.toFixed(3)));
    this.dom.offsetV.value = String(Number(hit.material.offsetV.toFixed(3)));
    this.dom.rotation.value = String(Number(hit.material.rotation.toFixed(1)));
    this.updatePreview(hit.material.texture);
    this.onOpen(hit);
    return true;
  }

  close({ requestLock = false } = {}) {
    if (!this.open) return;
    const brush = this.hit?.material ? {
      texture: this.hit.material.texture,
      scale: this.hit.material.scale,
      offsetU: this.hit.material.offsetU,
      offsetV: this.hit.material.offsetV,
      rotation: this.hit.material.rotation,
      animated: Boolean(this.hit.material.animated),
    } : null;
    this.open = false;
    this.hit = null;
    document.body.classList.remove('is-texture-editing');
    this.panel.setAttribute('aria-hidden', 'true');
    this.onClose({ requestLock, brush });
  }

  applyChanges() {
    if (!this.hit?.material) return;
    const material = this.hit.material;
    material.animated = this.dom.animated.checked;
    material.scale = clamp(Number(this.dom.scale.value) || 1, SCALE_MIN, SCALE_MAX);
    material.offsetU = clamp(Number(this.dom.offsetU.value) || 0, -OFFSET_LIMIT, OFFSET_LIMIT);
    material.offsetV = clamp(Number(this.dom.offsetV.value) || 0, -OFFSET_LIMIT, OFFSET_LIMIT);
    material.rotation = clamp(Number(this.dom.rotation.value) || 0, -ROTATION_LIMIT, ROTATION_LIMIT);

    this.dom.scale.value = String(Number(material.scale.toFixed(3)));
    this.dom.offsetU.value = String(Number(material.offsetU.toFixed(3)));
    this.dom.offsetV.value = String(Number(material.offsetV.toFixed(3)));
    this.dom.rotation.value = String(Number(material.rotation.toFixed(1)));
    this.updatePreview(material.texture);
    this.onChange(this.hit, material);
  }

  sectorForHit() {
    const level = this.getLevel();
    return level?.sectors?.[this.hit?.sectorIndex] || null;
  }

  texelLabel(textureId) {
    if (!textureId) return 'Без текстуры';
    return this.texturePack.get(textureId)?.label || textureId;
  }

  effectiveLabel() {
    const material = this.hit?.material;
    if (material?.texture) return this.texelLabel(material.texture);
    const sector = this.sectorForHit();
    if (sector?.panorama) {
      return `↳ ${this.panoramaPack?.get(sector.panorama)?.label || sector.panorama}`;
    }
    return 'Без текстуры';
  }

  syncTextureFields() {
    if (!this.hit?.material) return;
    this.dom.pickerButton.textContent = this.effectiveLabel();
    this.dom.animated.checked = Boolean(this.hit.material.animated);
    this.updatePreview(this.hit.material.texture);
  }

  updatePreview(textureId) {
    const texture = this.texturePack.get(textureId);
    if (texture) {
      this.dom.preview.src = `data/textures/${texture.file}`;
      return;
    }
    const sector = this.sectorForHit();
    const panorama = sector?.panorama ? this.panoramaPack?.get(sector.panorama) : null;
    if (panorama?.previewUrl) this.dom.preview.src = panorama.previewUrl;
  }
}
