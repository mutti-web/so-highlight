/**
 * アプリ内線アイコン（依存なし・24x24 viewBox）
 * 使い方: iconHtml('play') / iconButtonLabel('folder', '出力を開く')
 */
const ICON_INNER = {
  home: '<path d="M4 10.5 12 4l8 6.5V20a1 1 0 0 1-1 1h-5v-6H10v6H5a1 1 0 0 1-1-1z"/>',
  clock: '<circle cx="12" cy="12" r="8"/><path d="M12 8v4.5l3 1.5"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.88 1 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>',
  folder: '<path d="M3.5 8.5A1.5 1.5 0 0 1 5 7h4.2l1.6 1.8H19a1.5 1.5 0 0 1 1.5 1.5V17A1.5 1.5 0 0 1 19 18.5H5A1.5 1.5 0 0 1 3.5 17z"/>',
  refresh: '<path d="M19.5 12a7.5 7.5 0 1 1-2.2-5.3"/><path d="M19.5 4.5v5h-5"/>',
  trash: '<path d="M5 7.5h14M9.5 7.5V6a1 1 0 0 1 1-1h3a1 1 0 0 1 1 1v1.5M8 7.5l.7 11a1 1 0 0 0 1 1h4.6a1 1 0 0 0 1-1l.7-11"/>',
  play: '<path d="M9 7.2v9.6L17.2 12z"/>',
  pause: '<path d="M8.5 7h2.5v10H8.5zM13 7h2.5v10H13z"/>',
  crop: '<path d="M7 3.5V7H3.5M17 20.5V17h3.5M7 7h10v10H7z"/>',
  edit: '<path d="M13.5 5.5 18.5 10.5M5 19l1.2-4.8L15.8 4.6a1.5 1.5 0 0 1 2.1 0l1.5 1.5a1.5 1.5 0 0 1 0 2.1L9.8 17.8z"/>',
  ban: '<circle cx="12" cy="12" r="8"/><path d="m7.2 7.2 9.6 9.6"/>',
  plus: '<path d="M12 5.5v13M5.5 12h13"/>',
  filePlus: '<path d="M13 3.5H8A1.5 1.5 0 0 0 6.5 5v14A1.5 1.5 0 0 0 8 20.5h8a1.5 1.5 0 0 0 1.5-1.5V9z"/><path d="M13 3.5V9h5.5M12 12.5v5M9.5 15h5"/>',
  peak: '<path d="M3.5 16.5h2.2l1.6-4.2 2.2 8.4 2.4-12.2 2 7.2 1.8-3.6H20.5"/>',
};

function iconHtml(name, { size = 16, className = 'icon' } = {}) {
  const inner = ICON_INNER[name];
  if (!inner) {
    return '';
  }
  return (
    `<svg class="${className}" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" ` +
    'stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    `${inner}</svg>`
  );
}

function iconWithLabel(name, label, { size = 16 } = {}) {
  return `${iconHtml(name, { size })}<span class="btn__label">${label}</span>`;
}

window.soIcons = {
  html: iconHtml,
  labeled: iconWithLabel,
  names: Object.keys(ICON_INNER),
};
