import type { CommentSide } from './types.js';

export type SearchMode = 'diff' | 'files';
export type SearchSide = CommentSide | 'context';

export interface SearchMatch {
  fileId: string;
  oldLine: number | null;
  newLine: number | null;
  matchSide: SearchSide;
  lineText: string;
  lineOffset: number;
  matchStart: number;
  matchEnd: number;
}

export interface SearchGroup {
  fileId: string;
  path: string;
  fullFileTooLarge?: boolean;
  matches: SearchMatch[];
}

export interface SearchResponse {
  snapshotDigest: string;
  truncated: boolean;
  totalMatches: number;
  searchedFileCount: number;
  skippedFileCount: number;
  groups: SearchGroup[];
}

export function literalMatcher(query: string, caseSensitive: boolean) {
  const needle = caseSensitive ? query : query.toLowerCase();
  return function* find(line: string) {
    if (!needle) return;
    const haystack = caseSensitive ? line : line.toLowerCase();
    let found = haystack.indexOf(needle);
    if (found < 0) return;

    // Unicode lowercase can expand a character. Map the folded offsets to the
    // original UTF-16 span only when needed.
    let starts: number[] | undefined;
    let ends: number[] | undefined;
    if (haystack.length !== line.length) {
      starts = [];
      ends = [];
      let offset = 0;
      for (const char of line) {
        for (let i = 0; i < char.toLowerCase().length; i += 1) {
          starts.push(offset);
          ends.push(offset + char.length);
        }
        offset += char.length;
      }
    }

    while (found >= 0) {
      const end = found + needle.length;
      yield { start: starts?.[found] ?? found, end: ends?.[end - 1] ?? end };
      found = haystack.indexOf(needle, end);
    }
  };
}
