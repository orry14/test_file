import { IsArray, IsOptional, IsString } from 'class-validator';
import type { RosterRow } from '../roster-import.js';

/**
 * Body for `POST /api/users/import` when NOT uploading a file. Supply either:
 *   - `csv`: the raw CSV text (parsed server-side), or
 *   - `rows`: already-structured rows (e.g. the UI parsed an .xlsx client-side).
 *
 * When a multipart `file` is uploaded instead, this body is unused. Rows are
 * validated field-by-field in the service, so they're accepted loosely here.
 */
export class ImportRosterDto {
  @IsOptional()
  @IsString()
  csv?: string;

  @IsOptional()
  @IsArray()
  rows?: RosterRow[];
}
