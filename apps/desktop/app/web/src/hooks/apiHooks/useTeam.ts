import { useQuery } from '@tanstack/react-query';
import { teamApi } from '@api/team';
import type { TeamSnapshot } from '@appTypes/models';

export function useTeam() {
  return useQuery<TeamSnapshot>({
    queryKey: ['team-snapshot'],
    queryFn: teamApi.getSnapshot,
  });
}
