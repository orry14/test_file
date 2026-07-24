export type DeltaTone = 'success' | 'error' | 'neutral';

export const deltaTone = (delta: number, higherIsBetter: boolean): DeltaTone => {
  if (delta === 0) return 'neutral';
  const good = higherIsBetter ? delta > 0 : delta < 0;
  return good ? 'success' : 'error';
};

export const deltaLabel = (delta: number): string => (delta > 0 ? `+${delta}` : `${delta}`);
