import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import type { AuthenticatedUser } from '../../common/types/auth.types.js';
import { ChatService } from './chat.service.js';
import { ConvertMessageDto } from './dto/convert-message.dto.js';
import { PostThreadDto } from './dto/post-thread.dto.js';
import { SendMessageDto } from './dto/send-message.dto.js';

/**
 * Direct chat (manager-help widget). JWT-guarded globally; pair permissions
 * (shared team / admin) live in ChatService.
 */
@ApiTags('chat')
@ApiBearerAuth()
@Controller('chat')
export class ChatController {
  constructor(private readonly chat: ChatService) {}

  @Get('inbox')
  @ApiOperation({
    summary: 'Every thread I belong to — DMs, channels and shared sessions, newest first.',
  })
  inbox(@CurrentUser() user: AuthenticatedUser) {
    return this.chat.inbox(user.id, user.role);
  }

  @Get('directory')
  @ApiOperation({
    summary: 'Everything I can open — channels, people I may DM, shared sessions.',
  })
  directory(@CurrentUser() user: AuthenticatedUser) {
    return this.chat.directory(user.id, user.role);
  }

  @Post('thread/:threadKey/read')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Move my read cursor to this thread’s newest message.' })
  typing(@CurrentUser() user: AuthenticatedUser, @Param('threadKey') threadKey: string) {
    return this.chat.typing(user.id, threadKey, user.role);
  }

  @Post('thread/:threadKey/typing')
  @HttpCode(204)
  @ApiOperation({ summary: 'Signal that I am typing in this thread (never stored)' })
  typingSignal(
    @CurrentUser() user: AuthenticatedUser,
    @Param('threadKey') threadKey: string,
  ): Promise<void> {
    return this.chat.typing(user.id, threadKey, user.role);
  }

  markThreadRead(@CurrentUser() user: AuthenticatedUser, @Param('threadKey') threadKey: string) {
    return this.chat.markThreadRead(user.id, threadKey, user.role);
  }

  @Get('thread/:threadKey')
  @ApiOperation({
    summary:
      'Messages in a channel or session thread, oldest → newest. Pass ' +
      '?after=<createdAt|id> to poll for just the new ones.',
  })
  threadMessages(
    @CurrentUser() user: AuthenticatedUser,
    @Param('threadKey') threadKey: string,
    @Query('after') after?: string,
  ) {
    return this.chat.readThread(user.id, threadKey, after, user.role);
  }

  @Post('thread/:threadKey')
  @ApiOperation({ summary: 'Post to a channel (session threads open once shared).' })
  postThread(
    @CurrentUser() user: AuthenticatedUser,
    @Param('threadKey') threadKey: string,
    @Body() dto: PostThreadDto,
  ) {
    return this.chat.postToThread(user.id, threadKey, dto.text, {
      actorRole: user.role,
      replyTo: dto.replyTo,
    });
  }

  @Post('messages/:id/task')
  @ApiOperation({
    summary:
      'Promote a message into a task (source `chat`). Owner defaults to the ' +
      'sender. Idempotent — returns the existing task on repeat calls.',
  })
  convert(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ConvertMessageDto,
  ) {
    return this.chat.convertToTask(user.id, id, dto);
  }
}
