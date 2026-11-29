import { clamp } from './math.js';

const SCALE_MIN = 0.05;
const SCALE_MAX = 20;
const OFFSET_LIMIT = 100;
const ROTATION_LIMIT = 1080;

export class TextureEditor {
  constructor({ texturePack, onChange, onOpen, onClose }) {
    this.texturePack = texturePack;
    this.onChange = onChange || (() => {});
    this.onOpen = onOpen || (() => {});
    this.onClose = onClose || (() => {});
    this.hit = null;
    this.open = false;

    this.panel = document.getElementById('texture-editor');
    this.dom = {
      target: document.getElementById('texture-target-label'),
      select: document.getElementById('texture-select'),
      scale: document.getElementById('texture-scale'),
      offsetU: document.getElementById('texture-offset-u'),
      offsetV: document.getElementById('texture-offset-v'),
      rotation: document.getElementById('texture-rotation'),
      preview: document.getElementById('texture-preview'),
      close: document.getElementById('btn-texture-close'),
      reset: document.getElementById('btn-texture-reset'),
    };

    this.populateTextures();
    this.bind();
  }

  populateTextures() {
    this.dom.select.innerHTML = '';
    for (const texture of this.texturePack.manifest.textures) {
      const option = document.createElement('option');
      option.value = texture.id;
      option.textContent = texture.label || texture.id;
      this.dom.select.appendChild(option);
    }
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

    this.dom.select.addEventListener('change', () => this.applyChanges());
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
    this.dom.select.value = hit.material.texture;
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
    this.open = false;
    this.hit = null;
    document.body.classList.remove('is-texture-editing');
    this.panel.setAttribute('aria-hidden', 'true');
    this.onClose({ requestLock });
  }

  applyChanges() {
    if (!this.hit?.material) return;
    const material = this.hit.material;
    material.texture = this.dom.select.value || material.texture;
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

  updatePreview(textureId) {
    const texture = this.texturePack.get(textureId);
    if (texture) this.dom.preview.src = `data/textures/${texture.file}`;
  }
}
