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
 *
 * THIS SCRIPT ONLY CREATES. It is for standing the tools up the first time.
 * Measured against the live platform:
 *
 *   - A function's `id` IS its `name` ("save_checkin"), not a UUID. The env
 *     therefore holds names, and every agent already references them — so a
 *     definition change needs no env edit and no agent migration.
 *   - POST /public/functions on an existing name returns 409
 *     FunctionAlreadyExists. Re-running this can never update anything.
 *   - PUT /public/functions/{name} replaces the definition in place and takes
 *     effect immediately. PATCH is 405.
 *
 * So to CHANGE a live tool, PUT the full definition to
 * /public/functions/{name} — send it complete, since it replaces rather than
 * merges. Read the current one back with GET /public/functions/{name} first;
 * that is also your rollback.
 *
 * The parameter schemas below are the source of truth for what to PUT.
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
          description:
            'The member id given in your instructions for this call. Pass it exactly if you ' +
            'have it. Never ask the member for it and never invent one.',
        },
      },
      // Identity IS required, and that is not what made the agent ask for it.
      // Making these optional was tried and reverted the same morning: the
      // model simply stopped sending them, tool calls arrived as
      // `keys=[done,today]`, and check-ins could not be attributed at all —
      // trading a confusing question for silent data loss.
      //
      // What made it ask was the ERROR TEXT ('memberId is required'), which a
      // voice agent turned into a question to the member. That is fixed
      // separately in RopeteamService.UNIDENTIFIED_CALL. Required schema +
      // un-askable error is the combination that works: the model reliably
      // passes what the server injected, and can never ask a human for it.
      required: ['sessionRef', 'memberId'],
    },
    url: `${baseUrl}/api/ropeteam/tools/context`,
    headers,
    prompt:
      'Call this once near the start of a check-in call to ground your questions in the ' +
      "member's actual recent work. Pass sessionRef and memberId exactly as given in your " +
      'instructions. NEVER ask the member for an id or reference — they do not have one and ' +
      'would not know it. If you do not have them, call anyway and follow whatever the tool ' +
      'tells you.',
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
          description:
            'The member id given in your instructions for this call. Pass it exactly if you ' +
            'have it. Never ask the member for it and never invent one.',
        },
        done: { type: 'string', description: 'What they finished since the last check-in.' },
        today: { type: 'string', description: "What they're focused on today." },
        blockers: { type: 'string', description: "What's blocking them, or 'none'." },
        wins: { type: 'string', description: "Wins worth noting, or 'none'." },
      },
      // See the note on get_member_context — identity stays required.
      required: ['sessionRef', 'memberId', 'done', 'today'],
    },
    url: `${baseUrl}/api/ropeteam/tools/save-checkin`,
    headers,
    prompt:
      'Call exactly once, at the END of the check-in after covering all the questions. After ' +
      'it succeeds, tell the member their check-in is saved and sign off. NEVER ask the member ' +
      'for an id or reference — they do not have one. If the tool reports a problem, do exactly ' +
      'what it says and end the call warmly; never turn it into a question.',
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
