import React from 'react';
import { Users } from 'lucide-react';
import type { Collaborator } from '@appTypes/models';
import { UserAvatar } from '@components/UserAvatar';

interface CollaboratorListProps {
  collaborators: Collaborator[];
}

/** Teammates surfaced by the knowledge graph, each with the evidence for the link (KG-4). */
export const CollaboratorList: React.FC<CollaboratorListProps> = ({ collaborators }) => (
  <div className="rounded-2xl border border-white/10 bg-white/5 p-5 md:p-6">
    <div className="mb-4 flex items-center gap-2">
      <Users size={16} className="text-text-secondary" />
      <h2 className="n-h4 text-text-primary">Your collaborators</h2>
    </div>

    <ul className="space-y-3">
      {collaborators.map(({ member, reason }) => (
        <li key={member.id} className="flex items-center gap-3">
          <UserAvatar name={member.name} avatarUrl={member.avatarUrl} size={40} className="ring-1 ring-white/10" />
          <div className="min-w-0 flex-1">
            <p className="n-p3-medium truncate text-text-primary">{member.name}</p>
            <p className="n-label-regular truncate text-text-secondary">{reason}</p>
          </div>
        </li>
      ))}
    </ul>
  </div>
);
