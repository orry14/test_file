import { IsEmail } from 'class-validator';
import { Transform } from 'class-transformer';
import { ApiProperty } from '@nestjs/swagger';

export class DisconnectDto {
  @ApiProperty({
    example: 'jane@gmail.com',
    description: 'The connected Gmail address to disconnect',
  })
  @IsEmail()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim().toLowerCase() : value))
  email!: string;
}
