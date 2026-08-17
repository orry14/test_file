import { IsBoolean, IsIn, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';

export class ProjectDocsRequestDto {
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  projectKey!: string;
}

export class ProjectDocRefreshDto {
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  projectKey!: string;

  @IsIn(['prd', 'decisions'])
  kind!: 'prd' | 'decisions';
}

export class ProjectDocReviewDto {
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  projectKey!: string;

  @IsIn(['prd', 'decisions'])
  kind!: 'prd' | 'decisions';

  @IsOptional()
  @IsBoolean()
  reviewed?: boolean;
}
