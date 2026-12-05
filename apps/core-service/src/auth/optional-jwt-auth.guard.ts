import { ExecutionContext, Injectable } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';

/**
 * [M13.3] Runs the normal JWT strategy (signature, issuer, audience and the
 * database account check) when a Bearer token is present, but never rejects
 * the request: a missing, invalid or expired token simply leaves `req.user`
 * unset so the endpoint serves the public view.
 */
@Injectable()
export class OptionalJwtAuthGuard extends AuthGuard('jwt') {
  async canActivate(context: ExecutionContext): Promise<boolean> {
    try {
      await super.canActivate(context);
    } catch {
      // Fall through as an anonymous caller.
    }
    return true;
  }

  handleRequest<TUser = any>(err: unknown, user: TUser): TUser {
    return (err || !user ? undefined : user) as TUser;
  }
}
