// Everything from the API is inserted as text, never as HTML.
export function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value == null || value === false) continue;
    if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
    else node.setAttribute(key, value === true ? '' : value);
  }
  node.append(...children.flat().filter((c) => c != null && c !== false));
  return node;
}

export const clock = (ms) => `${Math.floor(ms / 60000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}`;

// Long tables start closed, so the page stays short.
export const fold = (label, content) => el('details', { class: 'fold' }, el('summary', {}, label), content);

// Spell icons come from Wowhead. A missing one just leaves the name.
export function icon(file, size = 'small') {
  if (!file) return null;
  const name = encodeURIComponent(file.replace(/\.jpg$/, '').toLowerCase());
  const px = size === 'small' ? 16 : 36;
  const img = el('img', { src: `https://wow.zamimg.com/images/wow/icons/${size}/${name}.jpg`, alt: '', width: px, height: px });
  img.addEventListener('error', () => img.remove());
  return img;
}
