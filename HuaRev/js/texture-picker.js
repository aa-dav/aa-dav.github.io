/**
 * Shared texture chooser. Normal textures and 360-degree cubemap panoramas
 * live in separate tabs; the caller decides which kind it can accept.
 */
export class TexturePicker {
  constructor({ texturePack, panoramaPack, onOpen, onClose }) {
    this.texturePack = texturePack;
    this.panoramaPack = panoramaPack;
    this.onOpen = onOpen || (() => {});
    this.onClose = onClose || (() => {});
    this.openState = null;
    this.tab = 'normal';

    this.root = document.getElementById('texture-picker');
    this.dom = {
      title: document.getElementById('texture-picker-title'),
      target: document.getElementById('texture-picker-target'),
      grid: document.getElementById('texture-picker-grid'),
      note: document.getElementById('texture-picker-note'),
      close: document.getElementById('btn-texture-picker-close'),
      normalTab: document.getElementById('texture-tab-normal'),
      panoramaTab: document.getElementById('texture-tab-panorama'),
    };

    this.dom.close.addEventListener('click', () => this.close());
    this.dom.normalTab.addEventListener('click', () => this.setTab('normal'));
    this.dom.panoramaTab.addEventListener('click', () => this.setTab('panorama'));
    this.root.addEventListener('pointerdown', (event) => {
      if (event.target === this.root) this.close();
    });
    window.addEventListener('keydown', (event) => {
      if (!this.openState || event.code !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      this.close();
    }, true);
  }

  isOpen() {
    return Boolean(this.openState);
  }

  open({
    title = 'ВЫБОР ТЕКСТУРЫ',
    target = '',
    current = null,
    panoramaCurrent = current,
    onSelect,
    initialTab = 'normal',
    allowPanorama = false,
    panoramaOnly = false,
    allowClear = false,
    allowEmptyTexture = false,
  }) {
    this.openState = {
      title,
      target,
      current,
      panoramaCurrent,
      onSelect,
      allowPanorama,
      panoramaOnly,
      allowClear,
      allowEmptyTexture,
    };
    document.body.classList.add('is-texture-picker');
    this.root.setAttribute('aria-hidden', 'false');
    this.dom.title.textContent = title;
    this.dom.target.textContent = target || 'ТЕКСТУРА';
    this.setTab(initialTab === 'panorama' && allowPanorama ? 'panorama' : 'normal');
    this.onOpen();
  }

  close() {
    if (!this.openState) return;
    this.openState = null;
    this.root.setAttribute('aria-hidden', 'true');
    document.body.classList.remove('is-texture-picker');
    this.dom.grid.replaceChildren();
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    this.onClose();
  }

  setTab(tab) {
    if (!this.openState) return;
    this.tab = tab === 'panorama' ? 'panorama' : 'normal';
    this.dom.normalTab.classList.toggle('is-active', this.tab === 'normal');
    this.dom.panoramaTab.classList.toggle('is-active', this.tab === 'panorama');
    this.renderGrid();
  }

  renderGrid() {
    if (!this.openState) return;
    const state = this.openState;
    const isPanoramaTab = this.tab === 'panorama';
    this.dom.grid.classList.toggle('is-panorama-grid', isPanoramaTab);
    this.dom.grid.replaceChildren();

    if (isPanoramaTab) {
      if (!state.allowPanorama) {
        this.dom.note.textContent = 'Панораму можно назначить только в поле «Окружение» сектора.';
      } else {
        this.dom.note.textContent = state.panoramaOnly
          ? 'Куб 360° — окружение всего сектора. Его используют поверхности без плоской текстуры.'
          : 'Панорама задаёт окружение всего сектора; эта поверхность будет использовать его.';
      }
      if (state.allowPanorama && state.allowClear) {
        this.dom.grid.appendChild(this.createTile({
          label: 'Без панорамы',
          empty: true,
          selected: !state.panoramaCurrent,
          onClick: () => this.choose('panorama', null),
        }));
      }
      const panoramas = this.panoramaPack?.entries || [];
      for (const panorama of panoramas) {
        this.dom.grid.appendChild(this.createTile({
          label: panorama.label,
          image: panorama.previewUrl,
          panorama: true,
          selected: state.panoramaCurrent === panorama.id,
          disabled: !state.allowPanorama,
          onClick: () => this.choose('panorama', panorama.id),
        }));
      }
      return;
    }

    const normalDisabled = Boolean(state.panoramaOnly);
    this.dom.note.textContent = normalDisabled
      ? 'Для поля «Окружение» используются только панорамы.'
      : (state.allowPanorama
        ? 'Плоская текстура поверхности. Можно оставить поверхность без текстуры — тогда используется панорама сектора.'
        : 'Обычные тайловые текстуры. Панорамы — во второй вкладке.');
    if (state.allowEmptyTexture && !normalDisabled) {
      this.dom.grid.appendChild(this.createTile({
        label: 'Без текстуры',
        empty: true,
        selected: !state.current,
        onClick: () => this.choose('empty', null),
      }));
    }
    const textures = this.texturePack?.manifest?.textures || [];
    for (const texture of textures) {
      this.dom.grid.appendChild(this.createTile({
        label: texture.label || texture.id,
        image: `data/textures/${texture.file}`,
        animated: Boolean(texture.animated),
        selected: state.current === texture.id,
        disabled: normalDisabled,
        onClick: () => this.choose('texture', texture.id),
      }));
    }
  }

  createTile({ label, image, panorama = false, empty = false, animated = false, selected = false, disabled = false, onClick }) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'texture-picker-tile';
    if (panorama) button.classList.add('is-panorama');
    if (selected) button.classList.add('is-selected');
    if (empty) button.classList.add('is-empty');
    button.disabled = disabled;
    if (empty) {
      const icon = document.createElement('span');
      icon.className = 'texture-picker-empty-icon';
      icon.textContent = '∅';
      button.appendChild(icon);
    } else {
      const img = document.createElement('img');
      img.src = image;
      img.alt = '';
      img.loading = 'lazy';
      button.appendChild(img);
    }
    const caption = document.createElement('span');
    caption.className = 'texture-picker-caption';
    caption.textContent = label;
    button.appendChild(caption);
    if (animated) {
      const badge = document.createElement('small');
      badge.className = 'texture-picker-badge';
      badge.textContent = 'WATER';
      button.appendChild(badge);
    }
    if (!disabled) button.addEventListener('click', onClick);
    return button;
  }

  choose(type, id) {
    if (!this.openState) return;
    if (type === 'panorama' && !this.openState.allowPanorama) return;
    const handler = this.openState.onSelect;
    this.close();
    if (handler) handler(type, id);
  }
}
