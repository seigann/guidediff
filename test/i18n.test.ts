import { describe, expect, it } from 'vitest';
import i18n, { normalizeLocale, resolveInitialLocale } from '../src/web/i18n.js';
import en from '../src/web/locales/en.json';
import zhCN from '../src/web/locales/zh-CN.json';

const PLURAL_SUFFIX_RE = /_(zero|one|two|few|many|other)$/;

function flattenKeys(
  obj: Record<string, unknown>,
  prefix = '',
): Array<{ key: string; value: string }> {
  const entries: Array<{ key: string; value: string }> = [];
  for (const [k, v] of Object.entries(obj)) {
    const full = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      entries.push(...flattenKeys(v as Record<string, unknown>, full));
    } else {
      entries.push({ key: full, value: String(v ?? '') });
    }
  }
  return entries;
}

describe('web i18n locale dictionaries & detection', () => {
  it('maintains complete key parity and non-empty strings across en.json and zh-CN.json', () => {
    const enEntries = flattenKeys(en);
    const zhEntries = flattenKeys(zhCN);

    expect(enEntries.length).toBeGreaterThan(50);
    for (const entry of [...enEntries, ...zhEntries]) {
      expect(entry.value.trim().length, `Empty value for key ${entry.key}`).toBeGreaterThan(0);
    }

    const enBaseKeys = new Set(enEntries.map((e) => e.key.replace(PLURAL_SUFFIX_RE, '')));
    const zhBaseKeys = new Set(zhEntries.map((e) => e.key.replace(PLURAL_SUFFIX_RE, '')));

    const missingInZh = [...enBaseKeys].filter((k) => !zhBaseKeys.has(k));
    const extraInZh = [...zhBaseKeys].filter((k) => !enBaseKeys.has(k));
    expect(missingInZh).toEqual([]);
    expect(extraInZh).toEqual([]);

    // Every English pluralized base key must have both _one and _other, plus _other in zh-CN
    const enKeySet = new Set(enEntries.map((e) => e.key));
    const zhKeySet = new Set(zhEntries.map((e) => e.key));
    const pluralBases = new Set(
      enEntries
        .filter((e) => PLURAL_SUFFIX_RE.test(e.key))
        .map((e) => e.key.replace(PLURAL_SUFFIX_RE, '')),
    );
    for (const base of pluralBases) {
      expect(enKeySet.has(`${base}_one`), `Missing ${base}_one in en.json`).toBe(true);
      expect(enKeySet.has(`${base}_other`), `Missing ${base}_other in en.json`).toBe(true);
      expect(zhKeySet.has(`${base}_other`), `Missing ${base}_other in zh-CN.json`).toBe(true);
    }
  });

  it('localizes the whitespace setting and panel separators in both languages', () => {
    expect([en.topbar.options.showWhitespace, zhCN.topbar.options.showWhitespace]).toEqual([
      'Show whitespace',
      '显示空白字符',
    ]);
    expect([en.sidebar.resize, zhCN.sidebar.resize]).toEqual(['Resize sidebar', '调整侧边栏宽度']);
    expect([en.drawer.resize, zhCN.drawer.resize]).toEqual(['Resize drawer', '调整右侧抽屉宽度']);
  });

  it('keeps commit controls symmetric and localizes task group statistics', async () => {
    expect(Object.keys(en.commits).sort()).toEqual(Object.keys(zhCN.commits).sort());
    await i18n.changeLanguage('en');
    expect(i18n.t('commits.taskGroupStats', { repoCount: 2, commitCount: 3 })).toBe('2 repos · 3');
    await i18n.changeLanguage('zh-CN');
    expect(i18n.t('commits.taskGroupStats', { repoCount: 2, commitCount: 3 })).toBe('2 仓 · 3');
  });

  it.each([
    ['en', ['Code', 'Tests', 'Generated']],
    ['zh-CN', ['源码', '测试', '生成文件']],
  ])('localizes the shared file category labels in %s', async (locale, labels) => {
    await i18n.changeLanguage(locale);
    expect([
      i18n.t('sidebar.categoryCode'),
      i18n.t('sidebar.categoryTests'),
      i18n.t('sidebar.categoryGenerated'),
    ]).toEqual(labels);
  });

  it('normalizes Chinese and English locale variants and returns null for unsupported tags', () => {
    expect(normalizeLocale('zh')).toBe('zh-CN');
    expect(normalizeLocale('zh-CN')).toBe('zh-CN');
    expect(normalizeLocale('zh-Hans')).toBe('zh-CN');
    expect(normalizeLocale('zh-SG')).toBe('zh-CN');
    expect(normalizeLocale('zh-TW')).toBe('zh-CN');
    expect(normalizeLocale('zh_CN')).toBe('zh-CN');

    expect(normalizeLocale('en')).toBe('en');
    expect(normalizeLocale('en-US')).toBe('en');
    expect(normalizeLocale('en_GB')).toBe('en');

    expect(normalizeLocale('fr-FR')).toBeNull();
    expect(normalizeLocale('ja-JP')).toBeNull();
    expect(normalizeLocale('')).toBeNull();
    expect(normalizeLocale(null)).toBeNull();
  });

  it('resolves initial locale by URL ?lang > localStorage > browser > en fallback', () => {
    expect(
      resolveInitialLocale({
        search: '?ws=/tmp/repo&lang=zh-Hans',
        storageValue: 'en',
        browserLanguages: ['en-US'],
      }),
    ).toBe('zh-CN');

    expect(
      resolveInitialLocale({
        search: '?lang=en-GB',
        storageValue: 'zh-CN',
        browserLanguages: ['zh-CN'],
      }),
    ).toBe('en');

    expect(
      resolveInitialLocale({
        search: '',
        storageValue: 'zh-CN',
        browserLanguages: ['en-US'],
      }),
    ).toBe('zh-CN');

    expect(
      resolveInitialLocale({
        search: '',
        storageValue: null,
        browserLanguages: ['zh-TW', 'en-US'],
      }),
    ).toBe('zh-CN');

    expect(
      resolveInitialLocale({
        search: '',
        storageValue: null,
        browserLanguages: ['fr-FR', 'de-DE'],
      }),
    ).toBe('en');
  });

  it('pluralizes and interpolates English and Chinese translations accurately', async () => {
    await i18n.changeLanguage('en');
    expect(i18n.t('diffCanvas.filesCount', { count: 1 })).toBe('1 file');
    expect(i18n.t('diffCanvas.filesCount', { count: 5 })).toBe('5 files');
    expect(i18n.t('tabs.guideTitle', { count: 1 })).toBe('Guide (1 chapter)');
    expect(i18n.t('tabs.guideTitle', { count: 3 })).toBe('Guide (3 chapters)');
    expect(i18n.t('sidebar.commentCountTitle', { count: 1 })).toBe('1 comment');
    expect(i18n.t('sidebar.commentCountTitle', { count: 3 })).toBe('3 comments');

    await i18n.changeLanguage('zh-CN');
    expect(i18n.t('diffCanvas.filesCount', { count: 5 })).toBe('5 文件');
    expect(i18n.t('tabs.guideTitle', { count: 3 })).toBe('导读（3 章）');
    expect(i18n.t('sidebar.commentCountTitle', { count: 2 })).toBe('2 条批注');
  });
});
