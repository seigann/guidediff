import { z } from 'zod';
import type { DiffScope } from '../shared/types.js';
import { COMMIT_OID } from './commits.js';
import { HttpError } from './http/security.js';

const nonEmptyTrimmedString = (field: string) =>
  z.string({ error: `Missing required field: ${field}` }).refine((val) => val.trim().length > 0, {
    message: `Missing required field: ${field}`,
  });

const nonEmptyRawString = (field: string) =>
  z.string({ error: `Missing required field: ${field}` }).min(1, {
    message: `Missing required field: ${field}`,
  });

export const diffScopeSchema = z.enum(['branch', 'uncommitted']);
export const commentSideSchema = z.enum(['old', 'new']);
export const botChatModeSchema = z.enum(['home', 'new']);

export const viewedSchema = z.object({
  ws: nonEmptyTrimmedString('ws'),
  scope: z.string().optional(),
  repoId: nonEmptyTrimmedString('repoId'),
  filePath: nonEmptyRawString('filePath'),
  fingerprint: nonEmptyTrimmedString('fingerprint'),
  viewed: z.boolean().optional().default(false),
});

export const createCommentSchema = z.object({
  ws: nonEmptyTrimmedString('ws'),
  scope: z.string().optional(),
  repoId: nonEmptyTrimmedString('repoId'),
  repoName: z.string().optional(),
  filePath: nonEmptyRawString('filePath'),
  prefixedPath: z.string().optional(),
  side: z.string().optional(),
  startLine: z.number().int().min(0),
  endLine: z.number().int().min(0),
  codeSnippet: z.string().optional(),
  body: nonEmptyTrimmedString('body'),
});

const expectedVersion = nonEmptyTrimmedString('expectedVersion');
const commentIds = z
  .array(nonEmptyRawString('commentIds'))
  .min(1)
  .refine((ids) => new Set(ids).size === ids.length, { message: 'Duplicate comment IDs' });

export const updateCommentSchema = z.union([
  z.strictObject({
    ws: nonEmptyTrimmedString('ws'),
    scope: diffScopeSchema.optional(),
    expectedVersion: expectedVersion.optional(),
    body: nonEmptyTrimmedString('body'),
  }),
  z.strictObject({
    ws: nonEmptyTrimmedString('ws'),
    scope: diffScopeSchema,
    expectedVersion,
    action: z.enum(['resolve', 'reopen', 'acknowledge-change', 'mark-unsent']),
    expectedFileFingerprint: z.string().nullable().optional(),
  }),
]);

export const commentBatchSchema = z
  .strictObject({
    ws: nonEmptyTrimmedString('ws'),
    scope: diffScopeSchema,
    commentIds,
    expectedVersions: z.record(z.string(), expectedVersion),
  })
  .refine(
    ({ commentIds, expectedVersions }) =>
      Object.keys(expectedVersions).length === commentIds.length &&
      commentIds.every((id) => Object.hasOwn(expectedVersions, id)),
    { message: 'A version is required for every selected comment' },
  );

const deliverSessionTargetSchema = z.object({
  type: z.literal('session'),
  orcaSessionId: nonEmptyTrimmedString('target.orcaSessionId'),
  kind: z.enum(['chat', 'terminal']).optional(),
  label: z.string().optional(),
});

const deliverBotTargetSchema = z.object({
  type: z.literal('bot'),
  botName: nonEmptyTrimmedString('target.botName'),
  chatMode: botChatModeSchema.optional(),
  label: z.string().optional(),
});

export const deliverTargetSchema = z.discriminatedUnion('type', [
  deliverSessionTargetSchema,
  deliverBotTargetSchema,
]);

export const deliverRequestSchema = z
  .object({
    ws: nonEmptyTrimmedString('ws'),
    scope: diffScopeSchema.optional(),
    target: deliverTargetSchema,
    commentIds: commentIds.optional(),
    resend: z.boolean().optional(),
    expectedVersions: z.record(z.string(), expectedVersion).optional(),
    expectedFileFingerprints: z.record(z.string(), z.string().nullable()).optional(),
    headerNote: z.string().optional(),
    subject: z.string().optional(),
  })
  .refine((body) => !body.resend || body.commentIds !== undefined, {
    message: 'Resending requires explicit comment IDs',
  });

export const guideRequestSchema = z.object({
  workspace: nonEmptyTrimmedString('workspace'),
  scope: diffScopeSchema,
  targetType: z.enum(['session', 'bot']),
  targetId: nonEmptyTrimmedString('targetId'),
  chatMode: botChatModeSchema.optional(),
});

export function parseScope(raw: string | null | undefined): DiffScope {
  return raw === 'uncommitted' ? 'uncommitted' : 'branch';
}

export function formatZodError(err: z.ZodError): string {
  const first = err.issues[0];
  if (!first) return 'Invalid request payload';
  const pathStr = first.path.length > 0 ? `${first.path.join('.')}: ` : '';
  return `${pathStr}${first.message}`;
}

export function parseRequestBody<T>(schema: z.ZodType<T>, raw: unknown): T {
  const result = schema.safeParse(raw);
  if (!result.success) {
    throw new HttpError(400, formatZodError(result.error));
  }
  return result.data;
}

export const searchQuerySchema = z.strictObject({
  ws: z.string().trim().min(1),
  scope: diffScopeSchema,
  q: z.string().trim().min(1).max(200),
  mode: z.enum(['diff', 'files']).default('diff'),
  caseSensitive: z
    .enum(['true', 'false'])
    .default('false')
    .transform((value) => value === 'true'),
  fileId: z.string().min(1).max(8192).optional(),
  limit: z
    .string()
    .regex(/^\d{1,3}$/)
    .default('300')
    .transform(Number)
    .pipe(z.number().int().min(1).max(500)),
  snapshotDigest: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
});

export const commitQuerySchema = z.object({
  repoId: nonEmptyRawString('repoId'),
  sha: z.string().regex(COMMIT_OID, 'Expected a full lowercase commit OID'),
});
export const commitFileQuerySchema = commitQuerySchema.extend({ path: nonEmptyRawString('path') });
export const commitContentQuerySchema = commitFileQuerySchema.extend({ side: commentSideSchema });
