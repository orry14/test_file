'use strict';

/**
 * Pure, framework-free formatting helpers shared by the desktop Projects
 * "People" UI and its tests. CommonJS on purpose: `node --test` requires these
 * directly (there is no renderer test harness), and Vite imports them the same
 * way for the renderer. No React, DOM, or Node-only dependencies here.
 */

/**
 * The invitations awaiting THIS member's yes/no — the data behind the desktop
 * accept/decline banner. `mine` is doc.listMine's output (pending + active
 * grants for the caller); only the pending ones are decisions to make.
 */
function pendingInvitations(mine) {
  return (Array.isArray(mine) ? mine : []).filter(
    (g) => g && g.status === 'pending' && g.projectKey,
  );
}

/**
 * The label for an in-flight-work row in the Work panel.
 *
 * Split out because the collaborator status badge special-cases the access
 * status 'requested' as the text "asked to join". An earlier version reused that
 * badge for a work row purely for its colour and so printed "asked to join" over
 * someone's uncommitted work. This is the single source of the correct word, so
 * a work row can never wear a collaborator-access label again.
 */
function workBadgeLabel() {
  return 'in progress';
}

/**
 * May the Project-settings (founder + discoverability) card render at all?
 * Owner/admin only — the SAME rule the server enforces on the inspect endpoint;
 * this is the convenience gate, not the boundary. Deciding it BEFORE the first
 * paint (rather than after a 403 returns) is what stops the admin card from
 * briefly flashing for a non-staff member.
 */
function projectSettingsVisible(isStaff) {
  return isStaff === true;
}

/**
 * The employee-facing access state for a discoverable project, derived from the
 * requester's OWN grant status (`accessStatus`, computed server-side). This is
 * the single source of the discovery control's wording, and it encodes the
 * server's request policy so the UI can never offer an action the API refuses:
 *
 *   (no grant)  -> 'available'  -> "Request to collaborate"
 *   'requested' -> 'pending'    -> "Waiting for approval"
 *   'declined'  -> 'declined'   -> "Request again"  (request() permits a fresh ask)
 *   'revoked'   -> 'revoked'    -> "Access revoked" (request() refuses re-request)
 *   'active'    -> 'approved'   -> handled in the readable list ("Open project")
 */
function accessState(accessStatus) {
  switch (accessStatus) {
    case 'requested':
      return 'pending';
    case 'declined':
      return 'declined';
    case 'revoked':
      return 'revoked';
    case 'active':
      return 'approved';
    default:
      return 'available';
  }
}

/**
 * Whether the "Request" action is offered for a state — a first ask or a retry.
 * Mirrors request() on the server: it writes a fresh `requested` grant from
 * `available` (no row) or `declined`, is an idempotent no-op while `pending`,
 * and REFUSES a `revoked` requester. The UI only shows the button where the
 * server would accept it; the server refuses regardless if a client shows more.
 */
function canRequestAccess(state) {
  return state === 'available' || state === 'declined';
}

module.exports = {
  pendingInvitations,
  workBadgeLabel,
  projectSettingsVisible,
  accessState,
  canRequestAccess,
};
