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

  it('parses English intent tag equivalents case-insensitively and exposes i18n label keys', () => {
    expect(parseCommentTag('[blocker] Guard null dereference')).toEqual({
      tag: 'must',
      text: 'Guard null dereference',
    });
    expect(parseCommentTag('[must-fix] Avoid mutating input array')).toEqual({
      tag: 'must',
      text: 'Avoid mutating input array',
    });
    expect(parseCommentTag('[Suggestion] Track TTL expiry separately')).toEqual({
      tag: 'sug',
      text: 'Track TTL expiry separately',
    });
    expect(parseCommentTag('[question] Should stale reads increment hits?')).toEqual({
      tag: 'ask',
      text: 'Should stale reads increment hits?',
    });
    expect(getCommentTagMeta('must')?.labelKey).toBe('comments.tags.must');
    expect(getCommentTagMeta('sug')?.labelKey).toBe('comments.tags.sug');
    expect(getCommentTagMeta('ask')?.labelKey).toBe('comments.tags.ask');

    // Re-encoding English-prefixed comment does not stack prefixes
    expect(encodeCommentTag('sug', '[question] Should stale reads increment hits?')).toBe(
      '[建议] Should stale reads increment hits?',
    );
  });

  it('strips redundant leading chapter numbers cleanly', () => {
    expect(cleanChapterTitle('1. 对外契约与受控高亮收口')).toBe('对外契约与受控高亮收口');
    expect(cleanChapterTitle('01 对外契约与受控高亮收口')).toBe('对外契约与受控高亮收口');
    expect(cleanChapterTitle('02 · 内置数据诊断 Provider')).toBe('内置数据诊断 Provider');
    expect(cleanChapterTitle('对外契约与受控高亮收口')).toBe('对外契约与受控高亮收口');
  });
});
