import React, { useMemo } from 'react';
import { UnassignedPanel as SharedUnassignedPanel } from '@ropeteam/ui';
import { useAppDispatch } from '@store/store';
import { fetchRoster } from '@store/slices/teamsSlice';
import { usersApi } from '@services/api';
import type { OrgNode } from '@data/orgHierarchy';

/**
 * The shared @ropeteam/ui panel on this app's write path — Overview injects it
 * as a slot beside the org graph; the Roles page renders the same panel from
 * inside the shared RolesPage.
 */
export interface UnassignedPanelProps {
  /** People with no manager set. */
  people: OrgNode[];
  /** Everyone — the candidate managers to choose from. */
  nodes: OrgNode[];
  /** Only admins may set reporting lines; everyone else sees a read-only list. */
  canEdit: boolean;
  emptyHeadline?: string;
  emptyBody?: string;
}

export const UnassignedPanel: React.FC<UnassignedPanelProps> = (props) => {
  const dispatch = useAppDispatch();

  // Re-read after the write so the tree rebuilds from the saved rows rather
  // than from an optimistic guess that might not match what the API stored.
  const setManager = useMemo(
    () => async (personId: string, managerId: string | null) => {
      await usersApi.setManager(personId, managerId);
      await dispatch(fetchRoster());
    },
    [dispatch],
  );

  return <SharedUnassignedPanel {...props} setManager={setManager} />;
};

export default UnassignedPanel;
