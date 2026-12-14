import { describe, expect, it } from 'vitest';
import { HttpError } from '../src/server/http/security.js';
import {
  createCommentSchema,
  deliverRequestSchema,
  guideRequestSchema,
  parseRequestBody,
  parseScope,
  updateCommentSchema,
  viewedSchema,
} from '../src/server/schemas.js';

describe('server Zod request schemas', () => {
  it('validates viewedSchema payloads and defaults viewed to false', () => {
    const parsed = parseRequestBody(viewedSchema, {
      ws: '/workspace/demo',
      repoId: 'demo',
      filePath: 'src/index.ts',
      fingerprint: 'abc123',
    });
    expect(parsed.viewed).toBe(false);
    expect(parsed.ws).toBe('/workspace/demo');

    expect(() =>
      parseRequestBody(viewedSchema, {
        ws: '   ',
        repoId: 'demo',
        filePath: 'src/index.ts',
        fingerprint: 'abc123',
      }),
    ).toThrow(HttpError);
  });

  it('validates createCommentSchema and rejects blank body or negative lines', () => {
    const valid = parseRequestBody(createCommentSchema, {
      ws: '/workspace/demo',
      repoId: 'demo',
      filePath: 'src/store.ts',
      side: 'old',
      startLine: 10,
      endLine: 12,
      body: '[suggestion] Add guard clause',
    });
    expect(valid.startLine).toBe(10);
    expect(valid.endLine).toBe(12);

    expect(() =>
      parseRequestBody(createCommentSchema, {
        ws: '/workspace/demo',
        repoId: 'demo',
        filePath: 'src/store.ts',
        startLine: -1,
        endLine: 10,
        body: 'Valid body',
      }),
    ).toThrow(HttpError);

    expect(() =>
      parseRequestBody(createCommentSchema, {
        ws: '/workspace/demo',
        repoId: 'demo',
        filePath: 'src/store.ts',
        startLine: 1,
        endLine: 1,
        body: '   ',
      }),
    ).toThrow(HttpError);
  });

  it('validates updateCommentSchema cleanly', () => {
    expect(
      parseRequestBody(updateCommentSchema, {
        ws: '/workspace/demo',
        body: 'Updated note',
      }),
    ).toEqual({ ws: '/workspace/demo', body: 'Updated note' });

    expect(() =>
      parseRequestBody(updateCommentSchema, { ws: '/workspace/demo', body: '' }),
    ).toThrow(HttpError);
  });

  it('validates discriminated deliverRequestSchema for session and bot targets', () => {
    const sessionDeliver = parseRequestBody(deliverRequestSchema, {
      ws: '/workspace/demo',
      scope: 'branch',
      target: {
        type: 'session',
        orcaSessionId: 'orca_session_id:1234',
        kind: 'chat',
      },
      commentIds: ['c1'],
    });
    expect(sessionDeliver.target.type).toBe('session');

    const botDeliver = parseRequestBody(deliverRequestSchema, {
      ws: '/workspace/demo',
      target: {
        type: 'bot',
        botName: 'review-bot',
        chatMode: 'new',
      },
    });
    expect(botDeliver.target.type).toBe('bot');

    expect(() =>
      parseRequestBody(deliverRequestSchema, {
        ws: '/workspace/demo',
        scope: 'invalid-scope',
        target: { type: 'session', orcaSessionId: 'abc' },
      }),
    ).toThrow(HttpError);

    expect(() =>
      parseRequestBody(deliverRequestSchema, {
        ws: '/workspace/demo',
        target: { type: 'bot', botName: 'review-bot', chatMode: 'invalid' },
      }),
    ).toThrow(HttpError);
  });

  it('validates guideRequestSchema strictly on scope and targetType', () => {
    const valid = parseRequestBody(guideRequestSchema, {
      workspace: '/workspace/demo',
      scope: 'uncommitted',
      targetType: 'bot',
      targetId: 'dev-bot',
      chatMode: 'home',
    });
    expect(valid.scope).toBe('uncommitted');

    expect(() =>
      parseRequestBody(guideRequestSchema, {
        workspace: '/workspace/demo',
        scope: 'all',
        targetType: 'session',
        targetId: 'sess-1',
      }),
    ).toThrow(HttpError);

    expect(parseScope('uncommitted')).toBe('uncommitted');
    expect(parseScope('anything-else')).toBe('branch');
    expect(parseScope(null)).toBe('branch');
  });

  it('preserves valid whitespace-only Git filenames while still rejecting empty filePath', () => {
    const viewed = parseRequestBody(viewedSchema, {
      ws: '/workspace/demo',
      repoId: 'demo',
      filePath: '   ',
      fingerprint: 'fp-space',
      viewed: true,
    });
    expect(viewed.filePath).toBe('   ');

    const comment = parseRequestBody(createCommentSchema, {
      ws: '/workspace/demo',
      repoId: 'demo',
      filePath: '   ',
      side: 'new',
      startLine: 1,
      endLine: 1,
      body: 'Valid comment on space-named file',
    });
    expect(comment.filePath).toBe('   ');

    expect(() =>
      parseRequestBody(viewedSchema, {
        ws: '/workspace/demo',
        repoId: 'demo',
        filePath: '',
        fingerprint: 'fp-empty',
      }),
    ).toThrow(HttpError);

    expect(() =>
      parseRequestBody(createCommentSchema, {
        ws: '/workspace/demo',
        repoId: 'demo',
        filePath: '',
        startLine: 1,
        endLine: 1,
        body: 'Should reject empty filePath',
      }),
    ).toThrow(HttpError);
  });
});
