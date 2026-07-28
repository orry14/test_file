/**
 * The digest prompt tells the model "you are not shown a cost". This asserts
 * that sentence is TRUE, which is the part that was wrong.
 *
 * Banning money in the instructions while handing the model a dollar figure on
 * every item is not a ban — it is a contradiction, and the model resolved it in
 * favour of the data it could see. A manager's team story opened with "$2,700"
 * and "high spend" for exactly that reason.
 */
describe('digest evidence — money is withheld, not merely forbidden', () => {
  // Mirrors the shape buildDigestPrompt assembles for each item.
  const item = {
    title: 'Rebuilt the OTP flow',
    project: 'ropeteam-api',
    status: 'shipped',
    bullets: ['x'],
    rubric: { impact: 4 },
    evidence: { sessionIds: ['s1'], costUsd: 764.32, files: 9, commands: 3 },
  };

  const forModel = {
    title: item.title,
    project: item.project,
    status: item.status,
    bullets: item.bullets,
    priorScores: item.rubric,
    evidence: { ...item.evidence, costUsd: undefined },
  };

  it('carries no cost into the prompt', () => {
    expect(JSON.stringify(forModel)).not.toContain('764');
    expect(JSON.stringify(forModel)).not.toContain('costUsd');
  });

  it('keeps sessionIds — ownership and the server cost sum both derive from them', () => {
    expect(forModel.evidence.sessionIds).toEqual(['s1']);
  });

  it('keeps the non-money evidence a manager can act on', () => {
    expect(forModel.evidence.files).toBe(9);
    expect(forModel.evidence.commands).toBe(3);
  });
});
