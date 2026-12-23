import { Request, Response, NextFunction } from 'express';
import { createSecretKey } from 'crypto';
import jwt from 'jsonwebtoken';
import { env } from '../config/env';
import { UnauthorizedError, ForbiddenError } from '../shared/errors';
import { JWTPayload } from '../shared/types';

// As a key object, because given a string jsonwebtoken first tries to parse it as a public key,
// which was 9% of all CPU under load
const secret = createSecretKey(Buffer.from(env.JWT_SECRET));

export interface AuthRequest extends Request {
  user?: JWTPayload;
}

export function authenticate(req: AuthRequest, _res: Response, next: NextFunction): void {
  try {
    const authHeader = req.headers.authorization;
    
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      throw new UnauthorizedError('No token provided');
    }
    
    const token = authHeader.substring(7);
    
    const decoded = jwt.verify(token, secret, {
      algorithms: ['HS256'],
      issuer: env.JWT_ISSUER,
      audience: env.JWT_AUDIENCE,
    }) as JWTPayload;
    
    req.user = decoded;
    next();
  } catch (error) {
    if (error instanceof jwt.JsonWebTokenError) {
      next(new UnauthorizedError('Invalid token'));
    } else {
      next(error);
    }
  }
}

export function signToken(role: JWTPayload['role'], userId: string): string {
  return jwt.sign({ userId, role }, secret, {
    issuer: env.JWT_ISSUER,
    audience: env.JWT_AUDIENCE,
    expiresIn: env.JWT_EXPIRES_IN as jwt.SignOptions['expiresIn'],
  });
}

/** Customers and restaurants see their own orders, riders the orders assigned to them. */
export function canViewOrder(
  user: JWTPayload,
  order: { customerId: string; restaurantId: string; assignedRiderId?: string }
): boolean {
  if (user.role === 'customer') return order.customerId === user.userId;
  if (user.role === 'restaurant') return order.restaurantId === user.userId;
  if (user.role === 'rider') return order.assignedRiderId === user.userId;
  return user.role === 'admin';
}

export function requireRole(...roles: JWTPayload['role'][]) {
  return (req: AuthRequest, _res: Response, next: NextFunction): void => {
    if (!req.user) {
      return next(new UnauthorizedError('Authentication required'));
    }
    
    if (!roles.includes(req.user.role)) {
      return next(new ForbiddenError('Insufficient permissions'));
    }
    
    next();
  };
}
