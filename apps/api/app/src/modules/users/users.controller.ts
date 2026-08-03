import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Res,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiConsumes, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import { Roles } from '../../common/decorators/roles.decorator.js';
import type { AuthenticatedUser } from '../../common/types/auth.types.js';
import { ImportRosterDto } from './dto/import-roster.dto.js';
import { InviteUserDto } from './dto/invite-user.dto.js';
import { UpdateManagerDto } from './dto/update-manager.dto.js';
import { UpdateMeDto } from './dto/update-me.dto.js';
import { UpdateRoleDto } from './dto/update-role.dto.js';
import { buildRosterTemplateCsv, parseRosterCsv, type RosterRow } from './roster-import.js';
import { UsersService } from './users.service.js';

/** Minimal shape of a multer upload — avoids depending on @types/multer. */
interface UploadedCsv {
  buffer: Buffer;
  originalname: string;
  mimetype: string;
  size: number;
}

/** Reject absurdly large uploads early (roster CSVs are tiny). */
const MAX_IMPORT_BYTES = 2 * 1024 * 1024;

@ApiTags('users')
@ApiBearerAuth()
@Controller()
export class UsersController {
  constructor(private readonly users: UsersService) {}

  @Get('me')
  @ApiOperation({
    summary:
      'Current user — used to validate the JWT on app boot. Self-heals: if ' +
      'the user row is missing but the JWT is valid, the row is recreated ' +
      'transparently using the JWT identity, so an external process that ' +
      "deletes user rows can't silently invalidate live sessions. Role + " +
      'permissions come from GET /api/me/permissions, not here.',
  })
  async me(@CurrentUser() user: AuthenticatedUser) {
    return this.users.findOrRecreateForJwt(user.id, user.email);
  }

  @Patch('me')
  @ApiOperation({
    summary:
      'Update the current user profile (display name, team function). ' +
      'Identity fields (id, email, status) are not patchable from here.',
  })
  updateMe(@CurrentUser() user: AuthenticatedUser, @Body() dto: UpdateMeDto) {
    return this.users.updateProfile(user.id, dto);
  }

  @Post('me/onboarding/complete')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Mark the current user as having finished or skipped the onboarding wizard. ' +
      'Idempotent — re-completing refreshes the timestamp. The UI gates the ' +
      'wizard purely on whether `onboardingCompletedAt` is set.',
  })
  completeOnboarding(@CurrentUser() user: AuthenticatedUser) {
    return this.users.completeOnboarding(user.id);
  }

  @Post('me/tutorial/complete')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Mark the current user as having finished or skipped the first-run product ' +
      'tour. Idempotent — re-completing refreshes the timestamp. The UI gates the ' +
      'walkthrough purely on whether `tutorialCompletedAt` is set.',
  })
  completeTutorial(@CurrentUser() user: AuthenticatedUser) {
    return this.users.completeTutorial(user.id);
  }

  @Get('users')
  @ApiOperation({
    summary: 'List assignable teammates (active + invited) — for the owner / watcher pickers.',
  })
  list() {
    return this.users.listAssignable();
  }

  @Get('users/all')
  @Roles('owner', 'admin')
  @ApiOperation({
    summary:
      'Full roster for admin pages (active + invited + deactivated) — powers ' +
      'the roles-management listing, including reactivation.',
  })
  listAll() {
    return this.users.listForAdmin();
  }

  @Post('users/invite')
  @Roles('owner', 'admin')
  @ApiOperation({
    summary:
      'Add a teammate to this org’s roster by email (admin only). Creates ' +
      'their row at the deterministic id and an `invited` membership, so they ' +
      'can be assigned to teams before their first sign-in. Sends nothing — ' +
      'use POST /orgs/current/invites to email a join link. Domain must be on ' +
      'the allowlist, and the org must have a free seat.',
  })
  invite(@Body() dto: InviteUserDto) {
    return this.users.addToRoster(dto.email, { name: dto.name });
  }

  @Get('users/import/template')
  @Roles('owner', 'admin')
  @Header('Content-Type', 'text/csv; charset=utf-8')
  @Header('Content-Disposition', 'attachment; filename="roster-template.csv"')
  @ApiOperation({
    summary:
      'Download the roster-import CSV template (admin only). Columns: email ' +
      '(required), name, role (admin|member). Open in Excel, fill in, and ' +
      'upload to POST /users/import.',
  })
  importTemplate(@Res() res: Response): void {
    // @Res() bypasses the global {success,data} wrapper so the browser gets a
    // raw downloadable .csv rather than JSON.
    res.send(buildRosterTemplateCsv());
  }

  @Post('users/import')
  @Roles('owner', 'admin')
  @ApiConsumes('multipart/form-data', 'application/json')
  @UseInterceptors(FileInterceptor('file'))
  @ApiOperation({
    summary:
      'Bulk-import a roster (admin only) — the batch version of /users/invite. ' +
      'Upload a filled-in CSV as multipart field "file", or POST JSON { csv } / ' +
      '{ rows }. Each row is invited; an admin role is applied. Returns a ' +
      'per-row summary (created / skipped / errors).',
  })
  async import(
    @CurrentUser() actor: AuthenticatedUser,
    @UploadedFile() file?: UploadedCsv,
    @Body() body?: ImportRosterDto,
  ) {
    let rows: RosterRow[];
    let parseErrors: { row: number; email?: string; reason: string }[] = [];

    if (file?.buffer) {
      if (file.size > MAX_IMPORT_BYTES) {
        throw new BadRequestException('CSV file too large (max 2 MB)');
      }
      const parsed = parseRosterCsv(file.buffer.toString('utf8'));
      rows = parsed.rows;
      parseErrors = parsed.errors;
    } else if (body?.csv) {
      const parsed = parseRosterCsv(body.csv);
      rows = parsed.rows;
      parseErrors = parsed.errors;
    } else if (body?.rows?.length) {
      rows = body.rows;
    } else {
      throw new BadRequestException(
        'Provide a CSV upload (field "file"), a "csv" string, or a non-empty "rows" array.',
      );
    }

    const result = await this.users.importRoster(actor.id, rows);
    // Fold any CSV structural problems into the same errors list.
    result.errors = [...parseErrors, ...result.errors];
    return result;
  }

  @Patch('users/:id/role')
  @Roles('owner', 'admin')
  @ApiOperation({
    summary:
      "Change a user's PLATFORM role (admin ⇄ member) — admin only, never your own. " +
      'DB-authoritative from then on; the bootstrap allowlist only elevates, never demotes.',
  })
  setRole(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: UpdateRoleDto,
  ) {
    return this.users.setRole(user.id, id, dto.role);
  }

  @Patch('users/:id/peer-visibility')
  @Roles('owner', 'admin')
  @ApiOperation({
    summary:
      "Hide or unhide someone's work from their TEAMMATES — admin only. Their own " +
      'manager and org admins still see them; nothing about what syncs changes.',
  })
  setPeerVisibility(
    @Param('id') id: string,
    @Body() body: { hidden?: boolean },
  ) {
    return this.users.setHiddenFromPeers(id, body?.hidden === true);
  }

  @Post('users/:id/remove')
  @Roles('owner', 'admin')
  @ApiOperation({
    summary:
      'Remove a user from the roster — NOT destructive. Resets their status to ' +
      "'pending' (the same state a fresh signup starts in), which drops them off " +
      'every roster page. Nothing about their row or synced data is deleted, and ' +
      'if they log back in they land back on active/everywhere automatically — ' +
      'there is no separate restore action. Admin only, never your own.',
  })
  removeUser(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.users.removeUser(user.id, id);
  }

  @Patch('users/:id/manager')
  @Roles('owner', 'admin')
  @ApiOperation({
    summary:
      "Set (or clear, with managerId: null) a user's manager — admin only. Rejects a " +
      'self-assignment or any assignment that would create a reporting cycle.',
  })
  setManager(@Param('id') id: string, @Body() dto: UpdateManagerDto) {
    // No `?? null` here on purpose: the DTO guarantees the field is present, so
    // a null is a deliberate "clear this line" rather than a request that forgot
    // to mention it. Coalescing would put the footgun straight back.
    return this.users.setManager(id, dto.managerId);
  }

  @Get('users/:id/direct-reports')
  @Roles('owner', 'admin')
  @ApiOperation({ summary: 'Everyone whose manager is this user (admin only).' })
  directReports(@Param('id') id: string) {
    return this.users.listDirectReports(id);
  }

  @Get('users/:id/subtree-summary')
  @Roles('owner', 'admin')
  @ApiOperation({
    summary:
      'How many people sit under this user in the reporting chain, at any depth (admin only).',
  })
  async subtreeSummary(@Param('id') id: string) {
    return { count: await this.users.getSubtreeCount(id) };
  }
}
