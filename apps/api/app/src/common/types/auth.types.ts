export interface JwtPayload {
  /** Subject — user id. */
  sub: string;
  email: string;
  /** Issued-at, seconds since epoch. */
  iat?: number;
  /** Expiry, seconds since epoch. */
  exp?: number;
}

export interface AuthenticatedUser {
  id: string;
  email: string;
}
