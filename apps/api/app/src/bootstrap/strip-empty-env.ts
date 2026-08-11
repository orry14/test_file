/**
 * Side-effect import: strip empty-string env vars from `process.env` before
 * anything else loads.
 *
 * **MUST be imported first in `main.ts`** — before any module that calls
 * `ConfigModule.forRoot()` at evaluation time (e.g. `AppModule`).
 *
 * Background: `@nestjs/config` populates `process.env` from `.env` only when
 * a key is not already present — `!(key in process.env)`. Empty placeholder
 * vars in the parent shell (e.g. Claude Code exports `ANTHROPIC_API_KEY=`)
 * silently shadow the real value in `.env` and AI extraction stops working.
 * Removing empty-string vars at boot lets `.env` win in those cases without
 * disturbing any real inherited values (CI secrets, prod env).
 */
for (const key of Object.keys(process.env)) {
  if (process.env[key] === '') delete process.env[key];
}
