import React, { useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  projectChannelKeyFor,
  TeamStoryCard as UiTeamStoryCard,
  type TeamStoryDataSource,
} from '@ropeteam/ui';
import { ropeteamApi } from '@services/api';
import { loadActiveOrg } from '@services/authStorage';
import { useShowCost } from '@data/showCost';

/**
 * The team digest on this app's data — the shared @ropeteam/ui card over the
 * HTTP layer. A 403 (a plain member — this surface isn't theirs) and a
 * transient failure both land as null, and the card renders nothing for null.
 */
export const TeamStoryCard: React.FC<{ windowLabel?: string; from?: string }> = ({
  windowLabel,
  from,
}) => {
  const showCost = useShowCost();
  const navigate = useNavigate();

  const dataSource = useMemo<TeamStoryDataSource>(
    () => ({
      getDigest: (query) =>
        ropeteamApi
          .teamDigest({ ...(query.from ? { from: query.from } : {}), window: query.window })
          .catch(() => null),
      // The endpoint keys "handled" off the insight itself; windowFrom stays
      // a desktop concern and is dropped at this boundary.
      adjustItem: ({ insightKey, acknowledge, handled }) =>
        ropeteamApi.adjustItem({
          insightKey,
          ...(acknowledge ? { acknowledge } : {}),
          ...(handled ? { handled } : {}),
        }),
      onePager: (query) =>
        ropeteamApi
          .onePager({ ...(query.from ? { from: query.from } : {}), window: query.window })
          .catch(() => null),
    }),
    [],
  );

  return (
    <UiTeamStoryCard
      dataSource={dataSource}
      windowLabel={windowLabel}
      from={from}
      showCost={showCost}
      onOpenProjectDocs={(project) => {
        const orgId = loadActiveOrg()?.orgId;
        if (!orgId) return;
        // Digest project names are canonical, so the lowercased name is the key.
        const key = projectChannelKeyFor(orgId, project.trim().toLowerCase());
        navigate(`/chat/${encodeURIComponent(key)}?tab=docs`);
      }}
    />
  );
};

export default TeamStoryCard;
