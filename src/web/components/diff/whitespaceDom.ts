// Pierre 1.7.3 uses [data-content] columns in both File and FileDiff.
// Code rows are direct children, alongside annotation, context and spacer rows.
const CODE_ROWS = '[data-content] > [data-line][data-line-type]';
const decoratedRoots = new WeakSet<ShadowRoot>();

export function updateWhitespaceMarkers(root: ShadowRoot, enabled: boolean) {
  if (!enabled) {
    if (!decoratedRoots.delete(root)) return;
    const parents = new Set<Node>();
    for (const marker of root.querySelectorAll(`${CODE_ROWS} [data-ws]`)) {
      parents.add(marker.parentNode!);
      marker.replaceWith(...marker.childNodes);
    }
    for (const parent of parents) parent.normalize();
    return;
  }

  decoratedRoots.add(root);
  for (const row of root.querySelectorAll(CODE_ROWS)) {
    markCodeText(row);
  }
}

function markCodeText(token: Element) {
  for (const node of Array.from(token.childNodes)) {
    if (node instanceof Element) {
      // Shiki and word-diff wrappers are spans. Skip previously marked text and controls.
      if (node.localName === 'span' && !node.matches('[data-ws], [data-line-annotation]')) {
        markCodeText(node);
      }
      continue;
    }
    if (!(node instanceof Text)) continue;

    const text = node.data;
    const parts = text.split(/( +|\t)/);
    if (parts.length === 1) continue;
    const doc = node.ownerDocument;
    const fragment = doc.createDocumentFragment();
    for (const part of parts) {
      if (!part) continue;
      if (part[0] === ' ' || part === '\t') {
        const marker = doc.createElement('span');
        marker.dataset.ws = part === '\t' ? 'tab' : 'space';
        marker.textContent = part;
        fragment.append(marker);
      } else {
        fragment.append(part);
      }
    }
    node.replaceWith(fragment);
  }
}
