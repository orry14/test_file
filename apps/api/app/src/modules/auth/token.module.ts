import { Module } from '@nestjs/common';
import { TokenService } from './token.service.js';

/**
 * TokenService on its own, deliberately.
 *
 * Three flows end by minting an org token — sign-in (`switch-org`), creating an
 * org, and accepting an invite — so OrgsModule and InvitesModule both need it.
 * Getting it from AuthModule would close a cycle: AuthModule already imports
 * OrgsModule (sign-in ends in a membership read), so OrgsModule importing
 * AuthModule back is `Cannot access 'OrgsModule' before initialization` at
 * boot. `forwardRef()` would silence that, but it hides a real layering
 * question rather than answering it.
 *
 * The answer is that token *minting* is not part of the auth domain's graph at
 * all: TokenService depends on exactly one thing, JwtService, which the global
 * CommonModule already exports. So this module imports nothing, can be imported
 * from anywhere, and cannot participate in a cycle by construction.
 */
@Module({
  providers: [TokenService],
  exports: [TokenService],
})
export class TokenModule {}
