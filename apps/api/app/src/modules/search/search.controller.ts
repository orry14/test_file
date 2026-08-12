import { Body, Controller, HttpCode, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { IsString, MaxLength, MinLength } from 'class-validator';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import { Public } from '../../common/decorators/public.decorator.js';
import type { AuthenticatedUser } from '../../common/types/auth.types.js';
import { DeviceSignatureGuard } from '../ropeteam/device-signature.guard.js';
import type { RopeSyncContext } from '../ropeteam/device-signature.guard.js';
import { RopeSync } from '../ropeteam/rope-sync.decorator.js';
import { SyncEnvelopeDto } from '../ropeteam/dto/sync-envelope.dto.js';
import { SearchService } from './search.service.js';

export class SearchRequestDto {
  @IsString()
  @MinLength(2)
  @MaxLength(200)
  q!: string;
}

@ApiTags('search')
@Controller('search')
export class SearchController {
  constructor(private readonly search: SearchService) {}

  @Post()
  @HttpCode(200)
  @ApiBearerAuth()
  @ApiOperation({
    summary:
      'Full-text search over chat and stored conversations. Every hit passes ' +
      'its own door as the caller; transcript hits are pointers — opening one ' +
      'walks the logged transcript read, nothing decrypts here.',
  })
  run(@CurrentUser() user: AuthenticatedUser, @Body() dto: SearchRequestDto) {
    return this.search.search(user.id, dto.q, user.role);
  }

  @Post('device')
  @Public()
  @UseGuards(DeviceSignatureGuard)
  @ApiOperation({ summary: 'Device twin of search — same doors, same shape.' })
  runForDevice(@RopeSync() ctx: RopeSyncContext, @Body() dto: SyncEnvelopeDto) {
    const b = dto.body ?? {};
    const q = typeof b.q === 'string' ? b.q : '';
    return this.search.search(ctx.device.memberId, q, ctx.role);
  }
}
