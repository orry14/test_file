/**
 * Real strings taken from stored Napster reports. They were written before the
 * no-cost rule existed, and they are why a manager's team story kept opening
 * with dollar figures long after the prompt banned them: the ban applied to
 * what we generate, never to what we had already stored and kept re-feeding.
 */
const stripMoney = (text: string): string =>
  text
    .replace(/\([^)]*[$£€]\s?\d[\d,]*(?:\.\d+)?[^)]*\)/g, '')
    .replace(/\s*(?:at|for|costing|worth|totalling|totaling)\s+[$£€]\s?\d[\d,]*(?:\.\d+)?/gi, '')
    .replace(/[$£€]\s?\d[\d,]*(?:\.\d+)?/g, '')
    .replace(/\b(?:highest|lowest|high|low)-cost\b/gi, 'largest')
    .replace(/\s{2,}/g, ' ')
    .replace(/\s+([,;.])/g, '$1')
    .trim();

describe('stripMoney', () => {
  it('drops a trailing "at $X" clause and leaves readable prose', () => {
    const got = stripMoney('Touched ~10 files over seven sub-tasks at $10.15, but repeated labels');
    expect(got).toBe('Touched ~10 files over seven sub-tasks, but repeated labels');
    expect(got).not.toMatch(/[$]/);
  });

  it('drops a parenthesised figure', () => {
    expect(stripMoney('Highest-cost session ($8.70) spanning ~12 files')).toBe(
      'largest session spanning ~12 files',
    );
  });

  it('handles the semicolon form', () => {
    expect(
      stripMoney('Test-authoring across ~6 spec files in one sub-task at $3.44; scoped work'),
    ).toBe('Test-authoring across ~6 spec files in one sub-task; scoped work');
  });

  it('catches thousands separators — the $2,700 that started this', () => {
    expect(stripMoney('accumulated roughly $2,700 in a single session')).not.toMatch(/2,700/);
  });

  it('leaves text with no money completely alone', () => {
    const clean = 'Rebuilt the OTP verification flow; shipped behind a flag.';
    expect(stripMoney(clean)).toBe(clean);
  });

  it('does not eat ordinary numbers', () => {
    expect(stripMoney('Touched 12 files across 3 repos')).toBe('Touched 12 files across 3 repos');
  });
});
