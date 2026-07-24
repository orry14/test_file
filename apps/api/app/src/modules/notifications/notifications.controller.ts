import { Controller, Get, HttpCode, HttpStatus, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import type { AuthenticatedUser } from '../../common/types/auth.types.js';
import { ListNotificationsDto } from './dto/list-notifications.dto.js';
import { NotificationsService } from './notifications.service.js';

/**
 * The top-bar bell's feed. Every route is JWT-guarded (global guard) and
 * hard-scoped to the caller — the recipient id comes from the token, never a
 * request param, so no one can read or mutate another user's notifications.
 */
@ApiTags('notifications')
@ApiBearerAuth()
@Controller('notifications')
export class NotificationsController {
  constructor(private readonly notifications: NotificationsService) {}

  @Get()
  @ApiOperation({
    summary: 'My notifications, newest first. Filters: unreadOnly, before (keyset cursor), limit.',
  })
  list(@CurrentUser() user: AuthenticatedUser, @Query() q: ListNotificationsDto) {
    return this.notifications.list(user.id, q);
  }

  @Get('unread-count')
  @ApiOperation({ summary: 'My unread count — the cheap poll target for the bell badge.' })
  async unreadCount(@CurrentUser() user: AuthenticatedUser) {
    return { count: await this.notifications.countUnread(user.id) };
  }

  @Patch(':id/read')
  @ApiOperation({ summary: 'Mark one of my notifications read (404 if not mine).' })
  markRead(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.notifications.markRead(user.id, id);
  }

  @Post('read-all')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Mark all my notifications read. Returns the count flipped.' })
  markAllRead(@CurrentUser() user: AuthenticatedUser) {
    return this.notifications.markAllRead(user.id);
  }
}
