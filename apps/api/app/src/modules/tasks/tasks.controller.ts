import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import type { AuthenticatedUser } from '../../common/types/auth.types.js';
import { CreateTaskDto } from './dto/create-task.dto.js';
import { ListTasksDto } from './dto/list-tasks.dto.js';
import { UpdateTaskDto } from './dto/update-task.dto.js';
import { TasksService } from './tasks.service.js';

/**
 * Tasks — partnership-board rules on Lead's role model. All routes JWT-guarded
 * (global guard); WHO-sees/edits-WHAT lives in TasksService.
 */
@ApiTags('tasks')
@ApiBearerAuth()
@Controller('tasks')
export class TasksController {
  constructor(private readonly tasks: TasksService) {}

  @Get()
  @ApiOperation({
    summary:
      'Role-scoped listing: admins see all; managers their own + their teams’; ' +
      'members what they own or created. Filters: ownerId, teamId, status, source.',
  })
  list(@CurrentUser() user: AuthenticatedUser, @Query() q: ListTasksDto) {
    return this.tasks.listForActor(user.id, q);
  }

  @Get(':id')
  @ApiOperation({ summary: 'One task (visibility-scoped — 404 when out of scope).' })
  get(@CurrentUser() user: AuthenticatedUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.tasks.getTask(user.id, id);
  }

  @Post()
  @ApiOperation({
    summary:
      'Create a task. Defaults: assigned to the caller, source `direct`, P3. ' +
      'Assigning to someone else requires admin or a manager of their team.',
  })
  create(@CurrentUser() user: AuthenticatedUser, @Body() dto: CreateTaskDto) {
    return this.tasks.createTask(user.id, dto);
  }

  @Patch(':id')
  @ApiOperation({
    summary:
      'Edit fields / move status. The assignee can claim delivery with ' +
      '`submitted`; only the assigner (or an admin) confirms `done` — unless ' +
      'the task is self-assigned.',
  })
  update(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateTaskDto,
  ) {
    return this.tasks.updateTask(user.id, id, dto);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Soft-delete (assigner or admin). The row is kept for audit.' })
  async remove(@CurrentUser() user: AuthenticatedUser, @Param('id', ParseUUIDPipe) id: string) {
    await this.tasks.deleteTask(user.id, id);
  }
}
