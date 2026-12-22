import { describe, expect, it } from 'vitest';
import { DEFAULT_PREFERENCES, parsePreferences } from '../src/web/preferences.js';

describe('stored review preferences', () => {
  it('loads older entries with default panel widths and whitespace markers off', () => {
    const prefs = parsePreferences(
      '{"theme":"light","diff":{"tabSize":4},"list":{"groupBy":"tree"}}',
    );
    expect(prefs).toMatchObject({
      theme: 'light',
      sidebarWidth: 264,
      drawerWidth: 356,
      diff: { tabSize: 4, showWhitespace: false },
      list: { groupBy: 'tree', groupCommitsByTaskId: false },
    });
    expect(parsePreferences(null)).toEqual(DEFAULT_PREFERENCES);
    expect(parsePreferences('{')).toEqual(DEFAULT_PREFERENCES);
  });

  it('defaults task grouping off and round-trips the stored boolean', () => {
    const defaults = parsePreferences(null);
    expect(defaults.list.groupCommitsByTaskId).toBe(false);
    const enabled = { ...defaults, list: { ...defaults.list, groupCommitsByTaskId: true } };
    expect(parsePreferences(JSON.stringify(enabled)).list).toEqual(enabled.list);
    expect(
      parsePreferences('{"list":{"groupCommitsByTaskId":"false"}}').list.groupCommitsByTaskId,
    ).toBe(false);
  });

  it('clamps both panel widths at their own limits', () => {
    expect(parsePreferences('{"sidebarWidth":0,"drawerWidth":1000}')).toMatchObject({
      sidebarWidth: 200,
      drawerWidth: 600,
    });
    expect(parsePreferences('{"sidebarWidth":1000,"drawerWidth":0}')).toMatchObject({
      sidebarWidth: 520,
      drawerWidth: 280,
    });
  });

  it('restores valid dimensions and whitespace settings and defaults invalid values', () => {
    expect(
      parsePreferences('{"sidebarWidth":314,"drawerWidth":438,"diff":{"showWhitespace":true}}'),
    ).toMatchObject({ sidebarWidth: 314, drawerWidth: 438, diff: { showWhitespace: true } });
    expect(
      parsePreferences(
        '{"sidebarWidth":"300","drawerWidth":null,"diff":{"showWhitespace":"false"}}',
      ),
    ).toMatchObject({ sidebarWidth: 264, drawerWidth: 356, diff: { showWhitespace: false } });
  });
});
