import { createHash } from 'node:crypto';

export interface PatchLimit {
  bytes: number;
  lines: number;
}

// Hash raw bytes through a latin1 string so chunking never splits a decoded UTF-8 character.
export async function computeCanonicalFileFingerprint(
  source: AsyncIterable<Buffer>,
  identity: readonly unknown[],
  options: { binary: boolean; patch: boolean; limit?: PatchLimit },
) {
  const hash = createHash('sha256').update(JSON.stringify(identity)).update('\0');
  let parts: string[] | undefined = options.limit ? [] : undefined;
  let bytes = 0;
  let lines = 0;
  let endsInLineFeed = true;
  let endsInCR = false;
  let prefix = '';
  let continuedLine = false;

  const consume = (text: string) => {
    if (!text) return;
    bytes += text.length;
    lines += text.match(/\n/g)?.length ?? 0;
    endsInLineFeed = text.endsWith('\n');
    if (parts && options.limit && (bytes > options.limit.bytes || lines > options.limit.lines)) {
      parts = undefined;
    }
    parts?.push(text);

    // Text blob IDs and similarity scores depend on the original line endings.
    // Binary patches retain full blob IDs so their content still affects the fingerprint.
    if (options.patch && !options.binary) {
      text = text.replace(
        /(^|\n)(?:index [^\n]*|(?:dis)?similarity index [^\n]*|\\ No newline at end of file)(?=\n|$)\n?/g,
        (line, boundary: string, offset: number) =>
          offset === 0 && continuedLine && !boundary ? line : boundary,
      );
    }
    hash.update(text, 'latin1');
  };

  for await (const chunk of source) {
    if (options.binary && !options.patch) {
      hash.update(chunk);
      bytes += chunk.length;
      continue;
    }

    let text: string = (endsInCR ? '\r' : '') + chunk.toString('latin1');
    endsInCR = text.endsWith('\r');
    if (endsInCR) text = text.slice(0, -1);
    text = prefix + text.replace(/\r\n/g, '\n');

    // Retain only short incomplete lines so header recognition works across chunks.
    // A long hunk line is always streamed straight through.
    const start = text.lastIndexOf('\n') + 1;
    if (text.length - start <= 256 && (start > 0 || !continuedLine)) {
      prefix = text.slice(start);
      text = text.slice(0, start);
    } else {
      prefix = '';
    }
    consume(text);
    if (text) continuedLine = !endsInLineFeed;
  }
  consume(prefix + (endsInCR ? '\r' : ''));
  if (!endsInLineFeed) consume('\n');
  return {
    fingerprint: hash.digest('hex'),
    text: parts && Buffer.from(parts.join(''), 'latin1').toString('utf8'),
    bytes,
    lines,
  };
}
