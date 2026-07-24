import { IsString, MinLength } from 'class-validator';
import { Transform } from 'class-transformer';
import { ApiProperty } from '@nestjs/swagger';

/**
 * Named distinctly from the Gmail/Jira DisconnectDtos — Swagger keys schemas by
 * class name, so a shared name would collide in the generated OpenAPI doc.
 */
export class BitbucketDisconnectDto {
  @ApiProperty({
    example: '557058:abc-123',
    description: 'The Atlassian accountId to disconnect',
  })
  @IsString()
  @MinLength(1)
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  accountId!: string;
}
