/**
 * One-time setup: create the Rope Team omniagent tools (explicit-flow
 * functions) on the Napster platform and print their ids.
 *
 *   get_member_context — live brief webhook (POST /api/ropeteam/tools/context)
 *   save_checkin       — structured save webhook (POST /api/ropeteam/tools/save-checkin)
 *
 * Run (from app/):  pnpm napster:functions
 *
 * Requires in env:
 *   ROPETEAM_NAPSTER_API_KEY  — Napster key (same one the API uses)
 *   ROPETEAM_TOOL_BASE_URL    — public origin of THIS api, reachable by Napster
 *                               (e.g. https://team-management-api.napster.ai;
 *                               use a tunnel for local dev)
 *   ROPETEAM_TOOL_KEY         — shared secret the webhooks validate
 *
 * Afterwards, put the printed ids in ROPETEAM_NAPSTER_FUNCTION_IDS (comma-
 * separated). They attach to each member's agent at provisioning time.
 * Idempotence note: re-running creates NEW functions — update the env var and
 * let stale ones rot (agents reference ids, not names).
 */
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../app.module.js';
import { AppConfigService } from '../modules/config/config.service.js';
import { NapsterClient } from '../modules/ropeteam/napster-client.js';

async function main(): Promise<void> {
  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error', 'warn'] });
  const cfg = app.get(AppConfigService).ropeteam;
  const baseUrl = ((process.env.ROPETEAM_TOOL_BASE_URL ?? '').trim() || cfg.toolBaseUrl).replace(
    /\/+$/,
    '',
  );
  const toolKey = (process.env.ROPETEAM_TOOL_KEY ?? '').trim() || cfg.toolKey;
  if (!baseUrl || !toolKey) {
    console.error(
      'Set ropeteam.toolBaseUrl + ropeteam.toolKey in coder.json/App Config ' +
        '(or the ROPETEAM_TOOL_BASE_URL / ROPETEAM_TOOL_KEY env overrides) first.',
    );
    await app.close();
    process.exit(1);
  }

  const napster = app.get(NapsterClient);
  const headers = { 'x-rope-tool-key': toolKey };

  const contextId = await napster.createFunction({
    name: 'get_member_context',
    description:
      "Fetch the live work context for the team member on this call: what they're working on " +
      'right now, recent check-ins, open blockers, and summaries of their last check-in calls.',
    parameters: {
      type: 'object',
      properties: {
        sessionRef: {
          type: 'string',
          description:
            'The session reference given in your instructions for this call. Pass it exactly.',
        },
        memberId: {
          type: 'string',
          description: 'The member id given in your instructions for this call. Pass it exactly.',
        },
      },
      // sessionRef stays optional at the schema level so agents provisioned
      // before it existed keep working — the server then falls back to "does
      // this member have a call open right now", which is weaker but still
      // refuses cold reads. See RopeteamService.resolveToolSession.
      required: ['memberId'],
    },
    url: `${baseUrl}/api/ropeteam/tools/context`,
    headers,
    prompt:
      'Call this once near the start of a check-in call to ground your questions in the ' +
      "member's actual recent work. Always pass the memberId exactly as given in your " +
      'instructions — never invent one.',
  });
  console.log(`get_member_context: ${contextId}`);

  const saveId = await napster.createFunction({
    name: 'save_checkin',
    description:
      "Save the member's daily check-in. One short line per field; pass 'none' for a field " +
      'with nothing to report.',
    parameters: {
      type: 'object',
      properties: {
        sessionRef: {
          type: 'string',
          description:
            'The session reference given in your instructions for this call. Pass it exactly.',
        },
        memberId: {
          type: 'string',
          description: 'The member id given in your instructions for this call. Pass it exactly.',
        },
        done: { type: 'string', description: 'What they finished since the last check-in.' },
        today: { type: 'string', description: "What they're focused on today." },
        blockers: { type: 'string', description: "What's blocking them, or 'none'." },
        wins: { type: 'string', description: "Wins worth noting, or 'none'." },
      },
      required: ['memberId', 'done', 'today'],
    },
    url: `${baseUrl}/api/ropeteam/tools/save-checkin`,
    headers,
    prompt:
      'Call exactly once, at the END of the check-in after covering all the questions. After ' +
      'it succeeds, tell the member their check-in is saved and sign off.',
  });
  console.log(`save_checkin: ${saveId}`);

  console.log('\nAdd to env:');
  console.log(`ROPETEAM_NAPSTER_FUNCTION_IDS=${contextId},${saveId}`);
  await app.close();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
