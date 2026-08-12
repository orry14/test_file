import { describe, expect, it } from '@jest/globals';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

/**
 * S13, extended — a member's OWN conversations may ground their OWN report and
 * story, and nothing else. Same shape as the chat firewall spec: the guarantee
 * is structural, so it is pinned in the source rather than in one run's inputs,
 * which fails the moment someone wires a peer's turns into an artifact.
 *
 * Three lines hold it:
 *  - the excerpt door refuses unless org transcript sync is on AND the stored
 *    index names the same member, so a peer's turns cannot leak through it;
 *  - report and story enrichment call that door only when actorId === memberId,
 *    so a peer- or manager-prepared artifact never carries someone else's turns;
 *  - only those two services reach the door — digest and 1:1-prep never do.
 */

const LAYER = join(process.cwd(), 'src/modules/ropeteam');
const read = (f: string): string => readFileSync(join(LAYER, f), 'utf8');

describe('own-transcript excerpts stay own-only (S13, extended)', () => {
  it('the excerpt door is gated on transcript sync and own-member', () => {
    const src = read('ropeteam.service.ts');
    expect(src).toContain('async getOwnTranscriptExcerpts(');
    expect(src).toContain('if (!sessionIds.length || !transcriptCryptoConfigured()) return out;');
    expect(src).toContain('if (org?.transcriptSync !== true) return out;');
    expect(src).toContain('if (!index || index.memberId !== memberId) continue;');
  });

  for (const file of ['report.service.ts', 'story.service.ts']) {
    it(`${file} enriches only when actorId === memberId`, () => {
      const src = read(file);
      let from = 0;
      let n = 0;
      for (;;) {
        const at = src.indexOf('getOwnTranscriptExcerpts(', from);
        if (at < 0) break;
        n += 1;
        const preceding = src.slice(Math.max(0, at - 160), at);
        expect(
          `${file}#${n}:${preceding.includes('actorId === memberId') ? 'gated' : 'UNGATED'}`,
        ).toBe(`${file}#${n}:gated`);
        from = at + 1;
      }
      expect(n).toBeGreaterThan(0);
    });
  }

  it('only the report and story services reach the excerpt door', () => {
    const callers = readdirSync(LAYER)
      .filter((f) => f.endsWith('.ts') && !f.endsWith('.spec.ts') && f !== 'ropeteam.service.ts')
      .filter((f) => read(f).includes('getOwnTranscriptExcerpts'))
      .sort();
    expect(callers).toEqual(['report.service.ts', 'story.service.ts']);
  });
});
