import { Controller, Get } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import type { AuthenticatedUser } from '../../common/types/auth.types.js';
import { ActivityService } from './activity.service.js';

@ApiTags('activity')
@ApiBearerAuth()
@Controller('activity')
export class ActivityController {
  constructor(private readonly activity: ActivityService) {}

  @Get('today')
  @ApiOperation({
    summary:
      "Per-member counts for today's work (tasks touched · Jira updates · " +
      'commits). Admins and team managers only; cached ~5 min.',
  })
  today(@CurrentUser() user: AuthenticatedUser) {
    return this.activity.today(user.id);
  }
}
