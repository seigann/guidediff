import React from 'react';
import { AlertTriangle, Info } from 'lucide-react';

const MAX_RENDER_CHARS = 4000;

type ProseBlock =
  | { kind: 'paragraph'; text: string }
  | { kind: 'list'; items: string[] }
  | { kind: 'code'; text: string }
  | { kind: 'callout'; tone: 'important' | 'warning'; lines: string[] };

/**
 * Render restricted inline formatting ONLY: `code` and **bold**.
 * Never generates links, images, or raw HTML.
 */
function renderInline(text: string): React.ReactNode[] {
  const nodes: React.ReactNode[] = [];
  const tokenRe = /(`[^`\n]+`|\*\*[^*\n]+\*\*)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let keyIdx = 0;

  while ((match = tokenRe.exec(text)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(text.slice(lastIndex, match.index));
    }
    const token = match[0];
    if (token.startsWith('`') && token.endsWith('`') && token.length >= 2) {
      nodes.push(
        <code key={`c-${keyIdx++}`} className="guide-inline-code">
          {token.slice(1, -1)}
        </code>,
      );
    } else if (token.startsWith('**') && token.endsWith('**') && token.length >= 4) {
      nodes.push(<strong key={`b-${keyIdx++}`}>{token.slice(2, -2)}</strong>);
    } else {
      nodes.push(token);
    }
    lastIndex = match.index + token.length;
  }

  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }
  return nodes;
}

function parseRestrictedProse(raw: string): ProseBlock[] {
  const clipped = raw.length > MAX_RENDER_CHARS ? raw.slice(0, MAX_RENDER_CHARS) : raw;
  const lines = clipped.replace(/\r\n/g, '\n').split('\n');
  const blocks: ProseBlock[] = [];

  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i += 1;
      continue;
    }

    // Fenced code block
    if (trimmed.startsWith('```')) {
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        codeLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length && lines[i].trim().startsWith('```')) {
        i += 1;
      }
      blocks.push({ kind: 'code', text: codeLines.join('\n') });
      continue;
    }

    // Callout block: > [!IMPORTANT] or > [!WARNING]
    const calloutMatch = trimmed.match(/^>\s*\[!(IMPORTANT|WARNING)\]\s*(.*)$/i);
    if (calloutMatch) {
      const tone =
        calloutMatch[1].toUpperCase() === 'WARNING' ? 'warning' : 'important';
      const bodyLines: string[] = [];
      if (calloutMatch[2].trim()) {
        bodyLines.push(calloutMatch[2].trim());
      }
      i += 1;
      while (i < lines.length && lines[i].trim().startsWith('>')) {
        const stripped = lines[i].trim().replace(/^>\s?/, '');
        if (stripped) bodyLines.push(stripped);
        i += 1;
      }
      blocks.push({ kind: 'callout', tone, lines: bodyLines });
      continue;
    }

    // Unordered list
    if (/^[-*]\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^[-*]\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^[-*]\s+/, ''));
        i += 1;
      }
      blocks.push({ kind: 'list', items });
      continue;
    }

    // Paragraph (consecutive plain lines)
    const paraLines: string[] = [];
    while (i < lines.length) {
      const cur = lines[i].trim();
      if (
        !cur ||
        cur.startsWith('```') ||
        /^[-*]\s+/.test(cur) ||
        /^>\s*\[!(IMPORTANT|WARNING)\]/i.test(cur)
      ) {
        break;
      }
      paraLines.push(cur);
      i += 1;
    }
    if (paraLines.length > 0) {
      blocks.push({ kind: 'paragraph', text: paraLines.join(' ') });
    }
  }

  return blocks;
}

interface SafeGuideProseProps {
  content: string;
}

/**
 * Strictly React-rendered restricted Markdown subset for Guide chapter overviews.
 * Supports ONLY <p>, <ul>/<li>, <strong>, <code>, <pre><code>, and [!IMPORTANT]/[!WARNING] callouts.
 */
export const SafeGuideProse: React.FC<SafeGuideProseProps> = ({ content }) => {
  const blocks = React.useMemo(() => parseRestrictedProse(content), [content]);

  return (
    <div className="guide-prose">
      {blocks.map((block, idx) => {
        if (block.kind === 'paragraph') {
          return (
            <p key={idx} className="guide-prose-p">
              {renderInline(block.text)}
            </p>
          );
        }
        if (block.kind === 'list') {
          return (
            <ul key={idx} className="guide-prose-ul">
              {block.items.map((item, j) => (
                <li key={j}>{renderInline(item)}</li>
              ))}
            </ul>
          );
        }
        if (block.kind === 'code') {
          return (
            <pre key={idx} className="guide-prose-pre">
              <code>{block.text}</code>
            </pre>
          );
        }
        return (
          <div key={idx} className={`guide-callout ${block.tone}`}>
            <div className="guide-callout-header">
              {block.tone === 'warning' ? (
                <AlertTriangle size={12} />
              ) : (
                <Info size={12} />
              )}
              <span>{block.tone === 'warning' ? 'WARNING' : 'IMPORTANT'}</span>
            </div>
            <div className="guide-callout-body">
              {block.lines.map((line, k) => (
                <p key={k}>{renderInline(line)}</p>
              ))}
            </div>
          </div>
        );
      })}
    </div>
  );
};
