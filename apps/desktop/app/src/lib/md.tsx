/**
 * Markdown for transcript prose, rendered as React elements.
 *
 * Deliberately not an HTML pipeline: nothing here ever touches
 * dangerouslySetInnerHTML, so model output cannot smuggle markup into the
 * renderer no matter what it contains. Links are the only live surface, and
 * only http(s) hrefs become clickable — they route through the main process's
 * shell:openExternal, which enforces the same scheme check again.
 *
 * Covers what model replies actually use: fenced code, headings, lists,
 * blockquotes, tables, rules, bold/italic/strike, inline code, links.
 */

import React from 'react';

const openLink = (url: string) => (e: React.MouseEvent) => {
  e.preventDefault();
  e.stopPropagation();
  window.tokenAPI?.openExternal?.(url);
};

/**
 * A single inline segment past this renders as plain text. The regex scan is
 * quadratic on degenerate input (a 20k-char run of `[` measured >1s, 40k ~4s,
 * on the renderer main thread) — real prose lines never get near this.
 */
const INLINE_MAX = 4000;

const INLINE_RE =
  /(`[^`\n]+`)|(\*\*[^*]+\*\*)|(\*[^*\n]+\*)|((?<![\w])_[^_\n]+_(?![\w]))|(~~[^~]+~~)|(\[[^\]\n]+\]\(https?:\/\/[^)\s]+\))|(https?:\/\/[^\s<>)]+)/;

function inline(text: string, keyBase = 'i', noLinks = false): React.ReactNode[] {
  const out: React.ReactNode[] = [];
  let rest = String(text);
  if (rest.length > INLINE_MAX) return [rest];
  let k = 0;
  while (rest) {
    const m = rest.match(INLINE_RE);
    if (!m) {
      out.push(rest);
      break;
    }
    if (m.index > 0) out.push(rest.slice(0, m.index));
    const tok = m[0];
    const key = `${keyBase}-${k++}`;
    if (m[1]) out.push(<code key={key}>{tok.slice(1, -1)}</code>);
    else if (m[2]) out.push(<strong key={key}>{inline(tok.slice(2, -2), key, noLinks)}</strong>);
    else if (m[3] || m[4]) out.push(<em key={key}>{inline(tok.slice(1, -1), key, noLinks)}</em>);
    else if (m[5]) out.push(<s key={key}>{inline(tok.slice(2, -2), key, noLinks)}</s>);
    else if (m[6]) {
      const label = tok.slice(1, tok.indexOf(']'));
      const url = tok.slice(tok.indexOf('](') + 2, -1);
      if (noLinks) out.push(label);
      else {
        out.push(
          <a key={key} href={url} title={url} onClick={openLink(url)}>
            {inline(label, key, true)}
          </a>,
        );
      }
    } else if (m[7]) {
      if (noLinks) out.push(tok);
      else {
        out.push(
          <a key={key} href={tok} title={tok} onClick={openLink(tok)}>
            {tok}
          </a>,
        );
      }
    }
    rest = rest.slice(m.index + tok.length);
  }
  return out;
}

const LIST_RE = /^(\s*)([-*+]|\d+\.)\s+(.*)$/;
const TABLE_DIV_RE = /^\s*\|?[\s:|-]+\|[\s:|-]*$/;

function listItems(lines: string[], keyBase: string) {
  const items: React.ReactNode[] = [];
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(LIST_RE);
    const nested = [];
    while (i + 1 < lines.length) {
      const n = lines[i + 1].match(LIST_RE);
      if (!n || n[1].length <= m[1].length) break;
      nested.push(lines[i + 1]);
      i++;
    }
    items.push(
      <li key={`${keyBase}-${i}`}>
        {inline(m[3], `${keyBase}-${i}`)}
        {nested.length ? listBlock(nested, `${keyBase}-${i}n`) : null}
      </li>,
    );
  }
  return items;
}

function listBlock(lines: string[], keyBase: string) {
  const ordered = /^\s*\d+\./.test(lines[0]);
  const Tag = ordered ? 'ol' : 'ul';
  return <Tag key={keyBase}>{listItems(lines, keyBase)}</Tag>;
}

function tableBlock(lines: string[], keyBase: string) {
  const cells = (line: string) =>
    line
      .replace(/^\s*\|/, '')
      .replace(/\|\s*$/, '')
      .split('|')
      .map((c) => c.trim());
  const head = cells(lines[0]);
  const rows = lines.slice(2).map(cells);
  return (
    <div key={keyBase} className="md-tablewrap">
      <table>
        <thead>
          <tr>
            {head.map((c, i) => (
              <th key={i}>{inline(c, `${keyBase}-h${i}`)}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, ri) => (
            <tr key={ri}>
              {r.map((c, ci) => (
                <td key={ci}>{inline(c, `${keyBase}-${ri}-${ci}`)}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Md({ text }: { text?: string | null }) {
  const lines = String(text || '').replace(/\r\n?/g, '\n').split('\n');
  const out: React.ReactNode[] = [];
  let k = 0;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim()) continue;
    const key = `b${k++}`;

    const fence = line.match(/^```(\S*)\s*$/);
    if (fence) {
      const body = [];
      i++;
      while (i < lines.length && !/^```\s*$/.test(lines[i])) body.push(lines[i++]);
      out.push(
        <pre key={key} className="md-fence">
          {fence[1] ? <span className="md-lang">{fence[1]}</span> : null}
          <code>{body.join('\n')}</code>
        </pre>,
      );
      continue;
    }

    const h = line.match(/^(#{1,4})\s+(.*)$/);
    if (h) {
      const Tag = `h${Math.min(h[1].length + 2, 6)}` as keyof JSX.IntrinsicElements;
      out.push(<Tag key={key}>{inline(h[2], key)}</Tag>);
      continue;
    }

    if (/^\s*(-{3,}|\*{3,})\s*$/.test(line)) {
      out.push(<hr key={key} />);
      continue;
    }

    if (/^>\s?/.test(line)) {
      const q = [line.replace(/^>\s?/, '')];
      while (i + 1 < lines.length && /^>\s?/.test(lines[i + 1])) q.push(lines[++i].replace(/^>\s?/, ''));
      out.push(<blockquote key={key}>{inline(q.join('\n'), key)}</blockquote>);
      continue;
    }

    if (LIST_RE.test(line)) {
      const l = [line];
      while (i + 1 < lines.length && LIST_RE.test(lines[i + 1])) l.push(lines[++i]);
      out.push(listBlock(l, key));
      continue;
    }

    if (line.includes('|') && i + 1 < lines.length && TABLE_DIV_RE.test(lines[i + 1])) {
      const t = [line, lines[i + 1]];
      i++;
      while (i + 1 < lines.length && lines[i + 1].includes('|') && lines[i + 1].trim()) t.push(lines[++i]);
      out.push(tableBlock(t, key));
      continue;
    }

    const p = [line];
    while (
      i + 1 < lines.length &&
      lines[i + 1].trim() &&
      !/^(```|#{1,4}\s|>\s?|\s*(-{3,}|\*{3,})\s*$)/.test(lines[i + 1]) &&
      !LIST_RE.test(lines[i + 1])
    ) {
      p.push(lines[++i]);
    }
    out.push(<p key={key}>{inline(p.join('\n'), key)}</p>);
  }

  return <div className="md">{out}</div>;
}

// Memoized: transcripts hold hundreds of turns and every live stream tick
// re-renders the list — reparsing only the turn whose text changed is the
// difference between smooth streaming and a frozen composer.
export default React.memo(Md);
