import { describe, expect, it } from 'vitest';
import {
  cleanChapterTitle,
  encodeCommentTag,
  getCommentTagMeta,
  parseCommentTag,
} from '../src/web/commentTags.js';

describe('commentTags & chapter title cleanup helpers', () => {
  it('parses plain comments without tags cleanly (100% backward compatible)', () => {
    expect(parseCommentTag('这里建议加个判空')).toEqual({
      tag: '',
      text: '这里建议加个判空',
    });
    expect(getCommentTagMeta('')).toBeNull();
  });

  it('round-trips optional intent tags without changing backend storage schema', () => {
    const encoded = encodeCommentTag('must', '需要先 clearSelection 再回调');
    expect(encoded).toBe('[必改] 需要先 clearSelection 再回调');

    const parsed = parseCommentTag(encoded);
    expect(parsed).toEqual({
      tag: 'must',
      text: '需要先 clearSelection 再回调',
    });
    expect(getCommentTagMeta(parsed.tag)?.label).toBe('必改');

    // Re-encoding with a different tag replaces instead of stacking prefixes
    expect(encodeCommentTag('ask', encoded)).toBe('[疑问] 需要先 clearSelection 再回调');
    expect(encodeCommentTag('', encoded)).toBe('需要先 clearSelection 再回调');
  });

  it('strips redundant leading chapter numbers cleanly', () => {
    expect(cleanChapterTitle('1. 对外契约与受控高亮收口')).toBe('对外契约与受控高亮收口');
    expect(cleanChapterTitle('01 对外契约与受控高亮收口')).toBe('对外契约与受控高亮收口');
    expect(cleanChapterTitle('02 · 内置数据诊断 Provider')).toBe('内置数据诊断 Provider');
    expect(cleanChapterTitle('对外契约与受控高亮收口')).toBe('对外契约与受控高亮收口');
  });
});
