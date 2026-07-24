import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  UploadedFiles,
  UseInterceptors,
} from '@nestjs/common';
import { FileFieldsInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiConsumes, ApiOperation, ApiTags } from '@nestjs/swagger';
import { IsIn, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';

/** One uploaded file as multer hands it over. */
interface UploadedFile {
  buffer: Buffer;
  mimetype: string;
  size: number;
}

/** Max photo/voice sizes — generous but bounded. */
const MAX_PHOTO_BYTES = 10 * 1024 * 1024; // 10 MB
const MAX_VOICE_BYTES = 25 * 1024 * 1024; // 25 MB
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import type { AuthenticatedUser } from '../../common/types/auth.types.js';
import { TwinService } from './twin.service.js';

class SendTwinMessageDto {
  @IsString()
  @MinLength(1)
  @MaxLength(4000)
  text!: string;
}

class CompleteCheckinDto {
  @IsString()
  @MinLength(2)
  @MaxLength(2000)
  summary!: string;
}

class SetTwinDto {
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  agentId!: string;
}

class CreateTwinDto {
  @IsString() @MinLength(1) @MaxLength(60) firstName!: string;
  @IsString() @MinLength(1) @MaxLength(60) lastName!: string;
  @IsString() @MinLength(2) @MaxLength(1000) description!: string;
  @IsIn(['male', 'female', 'nonBinary']) gender!: string;
  @IsString() @MinLength(2) @MaxLength(40) ethnicity!: string;
}

class MirrorTurnDto {
  @IsIn(['user', 'twin'])
  role!: 'user' | 'twin';

  @IsString()
  @MinLength(1)
  @MaxLength(4000)
  text!: string;

  @IsIn(['chat', 'voice'])
  via!: 'chat' | 'voice';
}

class ListCheckinsQuery {
  @IsOptional()
  @IsString()
  memberId?: string;

  @IsOptional()
  @IsString()
  date?: string;
}

/**
 * The digital twin. All routes JWT-guarded; per-route rules in TwinService.
 * Platform-dependent paths (provision, connections, twin replies) 503 cleanly
 * until TWIN_PLATFORM_API_KEY is configured — persistence works regardless.
 */
@ApiTags('twin')
@ApiBearerAuth()
@Controller('twin')
export class TwinController {
  constructor(private readonly twin: TwinService) {}

  @Get()
  @ApiOperation({ summary: 'Leader twin status (null until provisioned).' })
  get() {
    return this.twin.getTwin();
  }

  @Post('provision')
  @ApiOperation({ summary: 'Create the leader twin on Omniagent (admin only).' })
  provision(@CurrentUser() user: AuthenticatedUser) {
    return this.twin.provision(user.id);
  }

  @Post('connections')
  @ApiOperation({
    summary:
      'Mint a voice/video connection to the LEADER twin (check-in). The API ' +
      'key stays server-side; the browser gets the connection payload only.',
  })
  connection(@CurrentUser() user: AuthenticatedUser) {
    return this.twin.createConnection(user.id);
  }

  // ── per-person twins ──────────────────────────────────────────────────────

  @Get('agents')
  @ApiOperation({
    summary:
      'Existing Omniagent agents to pick from when setting up a twin ' +
      '(id, name, avatar preview). Photo-avatar agents are made in the ' +
      'Omniagent dashboard; this lists them for in-app assignment.',
  })
  agents() {
    return this.twin.listAgentOptions();
  }

  @Get('for/:userId')
  @ApiOperation({
    summary:
      'A person’s twin status — configured? has an avatar (video-callable) vs ' +
      'chat-only? Any signed-in user may read this (drives call/chat gating).',
  })
  statusFor(@CurrentUser() _user: AuthenticatedUser, @Param('userId') userId: string) {
    return this.twin.statusFor(userId);
  }

  @Post('for/:userId')
  @ApiOperation({
    summary:
      'Set a person’s twin to an existing agent (self, or admin for anyone). ' +
      'Body: { agentId }. The agent’s avatar (if any) makes it video-callable.',
  })
  setFor(
    @CurrentUser() user: AuthenticatedUser,
    @Param('userId') userId: string,
    @Body() dto: SetTwinDto,
  ) {
    return this.twin.setTwinFromAgent(user.id, userId, dto.agentId);
  }

  @Post('for/:userId/create')
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(
    FileFieldsInterceptor([
      { name: 'photo', maxCount: 1 },
      { name: 'voice', maxCount: 1 },
    ]),
  )
  @ApiOperation({
    summary:
      'Create a NEW twin from an uploaded photo (+ optional voice) and assign ' +
      'it to the user (self or admin). Multipart: photo (required), voice ' +
      '(optional), plus firstName/lastName/gender/ethnicity/description fields. ' +
      'Consent/KYC is platform-enforced — a DigitalTwinConsentRequired error ' +
      'surfaces if not granted.',
  })
  createFor(
    @CurrentUser() user: AuthenticatedUser,
    @Param('userId') userId: string,
    @UploadedFiles() files: { photo?: UploadedFile[]; voice?: UploadedFile[] },
    @Body() dto: CreateTwinDto,
  ) {
    const photo = files.photo?.[0];
    if (!photo) throw new BadRequestException('A photo is required');
    if (photo.size > MAX_PHOTO_BYTES) throw new BadRequestException('Photo too large (max 10 MB)');
    const voice = files.voice?.[0];
    if (voice && voice.size > MAX_VOICE_BYTES) {
      throw new BadRequestException('Voice clip too large (max 25 MB)');
    }
    return this.twin.createTwinFromPhoto(user.id, userId, {
      firstName: dto.firstName,
      lastName: dto.lastName,
      description: dto.description,
      gender: dto.gender,
      ethnicity: dto.ethnicity,
      photo: { buffer: photo.buffer, contentType: photo.mimetype },
      ...(voice ? { voice: { buffer: voice.buffer, contentType: voice.mimetype } } : {}),
    });
  }

  @Delete('for/:userId')
  @ApiOperation({ summary: 'Clear a person’s twin (self or admin).' })
  unsetFor(@CurrentUser() user: AuthenticatedUser, @Param('userId') userId: string) {
    return this.twin.unsetTwin(user.id, userId);
  }

  @Post('for/:userId/connections')
  @ApiOperation({
    summary:
      'Mint a video-call connection to a specific person’s twin. 503 when ' +
      'they have no twin, or a chat-only twin (no avatar).',
  })
  connectionTo(@CurrentUser() user: AuthenticatedUser, @Param('userId') userId: string) {
    return this.twin.createConnectionTo(user.id, userId);
  }

  @Get('messages')
  @ApiOperation({ summary: 'My thread with the twin (oldest → newest; ?after= to poll).' })
  messages(@CurrentUser() user: AuthenticatedUser, @Query('after') after?: string) {
    return this.twin.listMessages(user.id, after);
  }

  @Post('messages')
  @ApiOperation({
    summary:
      'Send a turn to the twin. Always persisted; `reply` is null until the ' +
      'platform brain is configured (realtime turns arrive via the connection).',
  })
  send(@CurrentUser() user: AuthenticatedUser, @Body() dto: SendTwinMessageDto) {
    return this.twin.sendMessage(user.id, dto.text);
  }

  @Post('messages/mirror')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary:
      'Mirror a finalized platform turn (voice or SDK chat) into the thread, ' +
      'so reloads never need a platform round-trip.',
  })
  mirror(@CurrentUser() user: AuthenticatedUser, @Body() dto: MirrorTurnDto) {
    return this.twin.mirrorTwinTurn(user.id, dto);
  }

  @Get('checkins/today')
  @ApiOperation({
    summary:
      'Today’s check-in for the caller (null if not started). The day is ' +
      'computed server-side in the team timezone — never client-side.',
  })
  todayCheckin(@CurrentUser() user: AuthenticatedUser) {
    return this.twin.getTodayCheckin(user.id);
  }

  @Post('checkins/start')
  @ApiOperation({ summary: 'Open (or resume) today’s check-in.' })
  startCheckin(@CurrentUser() user: AuthenticatedUser) {
    return this.twin.startCheckin(user.id);
  }

  @Post('checkins/complete')
  @ApiOperation({ summary: 'Finish today’s check-in with a summary.' })
  completeCheckin(@CurrentUser() user: AuthenticatedUser, @Body() dto: CompleteCheckinDto) {
    return this.twin.completeCheckin(user.id, dto.summary);
  }

  @Get('checkins')
  @ApiOperation({
    summary:
      'Check-ins (the dashboard read contract): staff see all, members their own. ' +
      'Filters: memberId, date (yyyy-mm-dd).',
  })
  checkins(@CurrentUser() user: AuthenticatedUser, @Query() q: ListCheckinsQuery) {
    return this.twin.listCheckins(user.id, q);
  }

  @Get('checkins/digest')
  @ApiOperation({
    summary:
      'Admin (Edo) check-in digest for a day (default today): every roster ' +
      'member’s status + summary, with blocked members surfaced as escalations. ' +
      'Qualitative — no productivity score.',
  })
  digest(@CurrentUser() user: AuthenticatedUser, @Query('date') date?: string) {
    return this.twin.buildDigest(user.id, date);
  }

  @Get('suggestions')
  @ApiOperation({ summary: 'My pending task suggestions (dismissed ones never resurface).' })
  suggestions(@CurrentUser() user: AuthenticatedUser) {
    return this.twin.listSuggestions(user.id);
  }

  @Post('suggestions/:id/accept')
  @ApiOperation({ summary: 'Accept → creates the task (source `checkin`).' })
  accept(@CurrentUser() user: AuthenticatedUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.twin.acceptSuggestion(user.id, id);
  }

  @Post('suggestions/:id/dismiss')
  @ApiOperation({ summary: 'Dismiss → hidden forever (content-hash dismissal memory).' })
  dismiss(@CurrentUser() user: AuthenticatedUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.twin.dismissSuggestion(user.id, id);
  }
}
