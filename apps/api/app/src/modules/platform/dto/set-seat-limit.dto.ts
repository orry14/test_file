import { ApiProperty } from '@nestjs/swagger';
import { IsInt, Max, Min } from 'class-validator';

export class SetSeatLimitDto {
  @ApiProperty({
    example: 60,
    minimum: 1,
    maximum: 100_000,
    description:
      'New seat ceiling for the org. May be set below current usage — nobody ' +
      'loses access, but no one new can be added until usage drops back under it.',
  })
  @IsInt({ message: 'seatLimit must be a whole number of seats.' })
  @Min(1, { message: 'An org needs at least 1 seat.' })
  @Max(100_000)
  seatLimit!: number;
}
