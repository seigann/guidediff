import { withGitOutput } from './gitDiff.js';

export class GitOutputLimit extends Error {
  constructor() {
    super('Git output exceeded its limit');
  }
}

export interface GitByteBudget {
  remaining: number;
}

export async function* boundGitOutput(
  output: AsyncIterable<Buffer>,
  budget: GitByteBudget,
): AsyncIterable<Buffer> {
  for await (const chunk of output) {
    budget.remaining -= chunk.length;
    if (budget.remaining < 0) throw new GitOutputLimit();
    yield chunk;
  }
}

export function collectGitOutput(
  repo: string,
  args: string[],
  signal: AbortSignal,
  limit: number | GitByteBudget,
): Promise<Buffer> {
  return withGitOutput(
    repo,
    args,
    async (output) => {
      const chunks: Buffer[] = [];
      for await (const chunk of boundGitOutput(
        output,
        typeof limit === 'number' ? { remaining: limit } : limit,
      )) {
        chunks.push(chunk);
      }
      return Buffer.concat(chunks);
    },
    signal,
    true,
  );
}
