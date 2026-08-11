import { IsEmail, IsOptional, IsString } from 'class-validator';
import { Transform } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class SignupDto {
  @ApiProperty({ example: 'jane@napster.com', description: 'Email — domain must be whitelisted' })
  @IsEmail()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim().toLowerCase() : value))
  email!: string;

  @ApiPropertyOptional({
    description:
      'Cloudflare Turnstile response token. Required only when the install runs ' +
      'public signup with Turnstile configured; ignored everywhere else.',
  })
  @IsOptional()
  @IsString()
  captchaToken?: string;
}
