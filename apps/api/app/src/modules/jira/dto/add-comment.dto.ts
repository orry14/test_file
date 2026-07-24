import { IsString, MinLength } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';

/**
 * Body for adding a comment to a Jira issue. Plain text in, the service wraps
 * it as ADF for Jira REST v3.
 *
 * Named distinctly so Swagger doesn't collide on schema names in the OpenAPI doc.
 */
export class AddJiraCommentDto {
  @ApiProperty({
    example: 'Pushed the fix — please re-test on the staging build.',
    description: 'Plain-text comment body; the server wraps it as ADF.',
  })
  @IsString()
  @MinLength(1)
  body!: string;
}
