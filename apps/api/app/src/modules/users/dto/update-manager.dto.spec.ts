import { describe, expect, it } from '@jest/globals';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { UpdateManagerDto } from './update-manager.dto.js';

/** Validate a raw request body exactly as the global ValidationPipe would. */
const check = async (body: unknown): Promise<string[]> => {
  const dto = plainToInstance(UpdateManagerDto, body);
  const errors = await validate(dto);
  return errors.flatMap((e) => Object.keys(e.constraints ?? {}));
};

describe('UpdateManagerDto', () => {
  it('accepts a manager id', async () => {
    expect(await check({ managerId: 'user-123' })).toEqual([]);
  });

  it('accepts an explicit null — the deliberate "clear this line"', async () => {
    expect(await check({ managerId: null })).toEqual([]);
  });

  it('REJECTS an omitted field, rather than silently clearing the manager', async () => {
    // The regression this DTO exists to prevent: `{}` used to validate, reach the
    // controller as undefined, get coalesced to null, and unassign someone.
    expect(await check({})).not.toEqual([]);
  });

  it('rejects a non-string manager id', async () => {
    expect(await check({ managerId: 42 })).not.toEqual([]);
  });
});
