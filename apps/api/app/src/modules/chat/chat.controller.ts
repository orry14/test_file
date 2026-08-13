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
  Delete,
  Patch,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import type { AuthenticatedUser } from '../../common/types/auth.types.js';
import { ChatService } from './chat.service.js';
import { ConvertMessageDto } from './dto/convert-message.dto.js';
import { ReactDto } from './dto/react.dto.js';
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

  @Get('thread/:threadKey/members')
  @ApiOperation({
    summary: 'A channel’s members — avatar, name and org-role badge, scoped to what I can see.',
  })
  threadMembers(@CurrentUser() user: AuthenticatedUser, @Param('threadKey') threadKey: string) {
    return this.chat.members(user.id, threadKey, user.role);
  }

  @Get('thread/:threadKey/replies/:parentId')
  @ApiOperation({ summary: 'The replies hanging off one message, oldest → newest.' })
  threadReplies(
    @CurrentUser() user: AuthenticatedUser,
    @Param('threadKey') threadKey: string,
    @Param('parentId') parentId: string,
  ) {
    return this.chat.readReplies(user.id, threadKey, parentId, user.role);
  }

  @Post('thread/:threadKey/messages/:id/react')
  @ApiOperation({ summary: 'Toggle one emoji on one message — the same call adds and removes.' })
  react(
    @CurrentUser() user: AuthenticatedUser,
    @Param('threadKey') threadKey: string,
    @Param('id') id: string,
    @Body() dto: ReactDto,
  ) {
    return this.chat.react(user.id, threadKey, id, dto.emoji, user.role);
  }

  @Patch('thread/:threadKey/messages/:id')
  @ApiOperation({ summary: 'Edit your own message.' })
  editMessage(
    @CurrentUser() user: AuthenticatedUser,
    @Param('threadKey') threadKey: string,
    @Param('id') id: string,
    @Body() dto: PostThreadDto,
  ) {
    return this.chat.editMessage(user.id, threadKey, id, dto.text, user.role);
  }

  @Delete('thread/:threadKey/messages/:id')
  @ApiOperation({ summary: 'Delete your own message — a tombstone, not a row removal.' })
  deleteMessage(
    @CurrentUser() user: AuthenticatedUser,
    @Param('threadKey') threadKey: string,
    @Param('id') id: string,
  ) {
    return this.chat.deleteMessage(user.id, threadKey, id, user.role);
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
