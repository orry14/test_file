import { useMutation } from '@tanstack/react-query';
import { twinApi } from '@api/twin';
import type { TeamSnapshot, TwinResult } from '@appTypes/models';

export function useTwinIntro() {
  return useMutation<TwinResult, Error, { stuckName: string; helperName: string; reason: string }>({
    mutationFn: (payload) => twinApi.draftIntro(payload),
  });
}

export function useTwinAsk() {
  return useMutation<TwinResult, Error, { question: string; snapshot: TeamSnapshot }>({
    mutationFn: ({ question, snapshot }) => twinApi.ask(question, snapshot),
  });
}
