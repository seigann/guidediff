// @vitest-environment jsdom

import { describe, expect, it, vi } from 'vitest';
import { updateWhitespaceMarkers } from '../src/web/components/diff/whitespaceDom.js';

const code = '\tconst   x = "a  b";\t  ';
const line =
  '<div data-line="1" data-line-type="context">\t<span>const   x</span> = <span>"a  b"</span>;\t  </div>';
const gutter = '<div data-gutter><div data-column-number="1">  1\t</div></div>';
const annotation =
  '<div data-line-annotation><div data-annotation-content>  comment\t<textarea>  draft\t</textarea></div></div>';
const control = '<button data-expand-button>  expand\t</button>';

function fixture() {
  const root = document.createElement('div').attachShadow({ mode: 'open' });
  root.innerHTML = `<pre><code>${gutter}<div data-content>${line}${annotation}${control}</div></code></pre>`;
  return { root, row: root.querySelector('[data-line]')! };
}

describe('whitespace markers in Pierre code rows', () => {
  it('keeps the original text in runs of spaces and individual tabs', () => {
    const { root, row } = fixture();
    expect(row.textContent).toBe(code);
    updateWhitespaceMarkers(root, true);
    expect(
      Array.from(row.querySelectorAll<HTMLElement>('[data-ws]'), (span) => [
        span.dataset.ws,
        span.textContent,
      ]),
    ).toEqual([
      ['tab', '\t'],
      ['space', '   '],
      ['space', ' '],
      ['space', ' '],
      ['space', '  '],
      ['tab', '\t'],
      ['space', '  '],
    ]);
    const range = document.createRange();
    range.selectNodeContents(row);
    expect(range.toString()).toBe(code);
  });

  it('ignores gutters, annotations and context controls', () => {
    const { root } = fixture();
    updateWhitespaceMarkers(root, true);
    expect(root.querySelector('[data-line-annotation]')?.textContent).toBe('  comment\t  draft\t');
    expect(root.querySelector('[data-expand-button]')?.textContent).toBe('  expand\t');
    expect(root.querySelector('[data-gutter]')?.textContent).toBe('  1\t');
    expect(
      root.querySelector(':is([data-gutter], [data-line-annotation], button) [data-ws]'),
    ).toBeNull();
  });

  it('handles repeated renders and new context rows then restores the original markup', () => {
    const { root, row } = fixture();
    const original = root.innerHTML;
    updateWhitespaceMarkers(root, true);
    const firstMarker = row.querySelector('[data-ws]');
    const column = root.querySelector('[data-content]')!;
    column.insertAdjacentHTML('beforeend', line);
    updateWhitespaceMarkers(root, true);
    expect(row.querySelector('[data-ws]')).toBe(firstMarker);
    expect(root.querySelectorAll('[data-ws]')).toHaveLength(14);
    column.lastElementChild?.remove();
    updateWhitespaceMarkers(root, false);
    expect(root.innerHTML).toBe(original);
    const query = vi.spyOn(root, 'querySelectorAll');
    updateWhitespaceMarkers(root, false);
    expect(query).not.toHaveBeenCalled();
  });
});
