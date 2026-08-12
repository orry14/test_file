import { describe, expect, it } from '@jest/globals';
import { splitSearchText } from './postgres-base.repository.js';

/**
 * The one invariant the search sidecar lives or dies by: `searchText` is a
 * wire to the tsvector column, never data. If it ever reached the stored doc,
 * a transcript chunk would carry its own plaintext beside its ciphertext.
 */
describe('splitSearchText', () => {
  it('strips the text from what gets stored and hands it back separately', () => {
    const { doc, searchText } = splitSearchText({
      id: 'transcript:s1:0',
      enc: { v: 1, iv: 'x', tag: 'y', data: 'z' },
      searchText: 'the plaintext turns',
    });
    expect(searchText).toBe('the plaintext turns');
    expect(doc).toEqual({ id: 'transcript:s1:0', enc: { v: 1, iv: 'x', tag: 'y', data: 'z' } });
    expect(JSON.stringify(doc)).not.toContain('plaintext');
  });

  it('a doc without the property stores unchanged and indexes nothing', () => {
    const { doc, searchText } = splitSearchText({ id: 'a', name: 'n' });
    expect(searchText).toBeNull();
    expect(doc).toEqual({ id: 'a', name: 'n' });
  });

  it('a non-string or empty searchText never reaches the index', () => {
    expect(splitSearchText({ id: 'a', searchText: 42 as never }).searchText).toBeNull();
    expect(splitSearchText({ id: 'a', searchText: '' }).searchText).toBeNull();
  });
});
