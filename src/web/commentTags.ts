export type CommentIntentTag = '' | 'must' | 'sug' | 'ask';

export type CommentTagLabelKey =
  | 'comments.tags.must'
  | 'comments.tags.sug'
  | 'comments.tags.ask';

export interface CommentTagMeta {
  key: Exclude<CommentIntentTag, ''>;
  label: string;
  labelKey: CommentTagLabelKey;
  cls: 'must' | 'sug' | 'ask';
}

export const COMMENT_TAGS: CommentTagMeta[] = [
  { key: 'must', label: '必改', labelKey: 'comments.tags.must', cls: 'must' },
  { key: 'sug', label: '建议', labelKey: 'comments.tags.sug', cls: 'sug' },
  { key: 'ask', label: '疑问', labelKey: 'comments.tags.ask', cls: 'ask' },
];

const LABEL_TO_KEY: Record<string, Exclude<CommentIntentTag, ''>> = {
  必改: 'must',
  建议: 'sug',
  疑问: 'ask',
  blocker: 'must',
  'must-fix': 'must',
  'must fix': 'must',
  must: 'must',
  suggestion: 'sug',
  sug: 'sug',
  question: 'ask',
  ask: 'ask',
};

const KEY_TO_LABEL: Record<Exclude<CommentIntentTag, ''>, string> = {
  must: '必改',
  sug: '建议',
  ask: '疑问',
};

const TAG_PREFIX_RE =
  /^\[(必改|建议|疑问|blocker|must-fix|must fix|must|suggestion|sug|question|ask)\]\s*/i;

/**
 * Parse an optional leading intent tag prefix (`[必改]` / `[建议]` / `[疑问]`
 * or English equivalents `[blocker]` / `[must-fix]` / `[suggestion]` / `[question]`)
 * from a stored comment body without modifying backend storage schema.
 */
export function parseCommentTag(rawBody: string): {
  tag: CommentIntentTag;
  text: string;
} {
  const trimmed = rawBody.trim();
  const match = trimmed.match(TAG_PREFIX_RE);
  if (!match) {
    return { tag: '', text: trimmed };
  }
  const key = LABEL_TO_KEY[match[1].toLowerCase()] ?? '';
  return {
    tag: key,
    text: trimmed.slice(match[0].length),
  };
}

/**
 * Combine an optional intent tag with comment text for zero-breaking backend persistence
 * and readable Orca / Agent Markdown export.
 */
export function encodeCommentTag(tag: CommentIntentTag, text: string): string {
  const cleaned = text.trim().replace(TAG_PREFIX_RE, '');
  if (!cleaned) return '';
  if (!tag) return cleaned;
  return `[${KEY_TO_LABEL[tag]}] ${cleaned}`;
}

export function getCommentTagMeta(tag: CommentIntentTag): CommentTagMeta | null {
  if (!tag) return null;
  return COMMENT_TAGS.find((item) => item.key === tag) ?? null;
}

/**
 * Strip redundant leading chapter numbers such as "01 ", "1. ", "01 · " when
 * rendering clean chapter titles in sidebar and headers.
 */
export function cleanChapterTitle(title: string): string {
  return (
    title.replace(/^\s*(?:\d{1,2}\s*[.\-、:：·]\s*|\d{2}\s+)/, '').trim() ||
    title.trim()
  );
}
