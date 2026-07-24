import { IsString, ValidateIf } from 'class-validator';

/**
 * Body for PATCH /api/users/:id/manager.
 *
 * `managerId` must be PRESENT: `null` clears the assignment (top of the org, or
 * not yet placed), a string sets it. Omitting the field is a bad request.
 *
 * That distinction is the point of this shape. The field was `@IsOptional()`,
 * which skips validation for `undefined` as well as `null` — so a body of `{}`
 * (a truncated request, a client that forgot the field, a mistyped key) arrived
 * as `undefined`, was coalesced to `null` by the controller, and silently
 * unassigned somebody's manager. Clearing a reporting line should take saying so.
 *
 * `ValidateIf` rather than `IsOptional` is what lets a deliberate `null` through
 * while still rejecting `undefined`: the string check is skipped only when the
 * value is exactly `null`, so a missing field falls through to `@IsString()`
 * and fails.
 */
export class UpdateManagerDto {
  @ValidateIf((_, value) => value !== null)
  @IsString()
  managerId!: string | null;
}
