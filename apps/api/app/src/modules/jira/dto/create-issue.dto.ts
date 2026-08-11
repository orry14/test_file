import { IsOptional, IsString, MaxLength, MinLength } from 'class-validator';
import { Transform } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

/**
 * Minimal fields for creating a Jira issue. The service wraps `description`
 * (plain text in, ADF on the wire — Jira REST v3 requires Atlassian Document
 * Format for rich-text fields).
 *
 * The `cloudId` is *not* in this body — it's a query parameter on the route
 * (consistent with the read endpoints).
 */
export class CreateJiraIssueDto {
  @ApiProperty({ example: 'KAN', description: 'Project key the issue belongs to' })
  @IsString()
  @MinLength(1)
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  projectKey!: string;

  @ApiProperty({ example: 'Task', description: 'Issue type name (Task, Bug, Story, ...)' })
  @IsString()
  @MinLength(1)
  issueType!: string;

  @ApiProperty({ example: 'Set up the staging environment', description: 'Issue title' })
  @IsString()
  @MinLength(1)
  @MaxLength(255)
  summary!: string;

  @ApiPropertyOptional({
    example: 'Provision the box, run the seed scripts, wire the database.',
    description: 'Plain-text description; the server wraps it as ADF for Jira.',
  })
  @IsOptional()
  @IsString()
  description?: string;

  @ApiPropertyOptional({
    example: '712020:73424e19-adc9-4464-9aaa-961425a12e1b',
    description: 'Atlassian accountId of the assignee. Omit to leave unassigned.',
  })
  @IsOptional()
  @IsString()
  assigneeAccountId?: string;

  @ApiPropertyOptional({
    example: 'High',
    description:
      'Priority name as configured in the project (High / Medium / Low / etc.). ' +
      'Omit to let Jira pick the project default.',
  })
  @IsOptional()
  @IsString()
  priority?: string;
}
