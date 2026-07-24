import { IsString, MinLength } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';

/**
 * Body for transitioning a Jira issue to a new status. The caller picks a
 * `transitionId` from `GET /jira/issues/:key/transitions` — Jira workflows are
 * customizable per-project, so we can't infer "move to Done" from a status
 * name alone.
 */
export class TransitionJiraIssueDto {
  @ApiProperty({
    example: '31',
    description:
      'Transition id from GET /jira/issues/:key/transitions. ' +
      'These are workflow-specific and not portable across projects.',
  })
  @IsString()
  @MinLength(1)
  transitionId!: string;
}
