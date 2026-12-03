import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import { UserRole } from '../types';
import { inMemoryStore } from '../lib/sanityStore';

const JWT_SECRET = process.env.JWT_SECRET || 'matoa-super-secret-jwt-key-2026';

export interface AuthenticatedUserPayload {
  userId: string;
  email: string;
  name: string;
  role: UserRole;
  autoEcoleId?: string;
  codeEleveUnique?: string;
  sessionId?: string;
}

export interface AuthenticatedRequest extends Request {
  user?: AuthenticatedUserPayload;
}

export function signJwtToken(payload: AuthenticatedUserPayload): string {
  return jwt.sign(payload, JWT_SECRET, { expiresIn: '7d' });
}

export function verifyJwtToken(token: string): AuthenticatedUserPayload | null {
  try {
    return jwt.verify(token, JWT_SECRET) as AuthenticatedUserPayload;
  } catch (err) {
    return null;
  }
}

export async function authMiddleware(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Accès non autorisé. Jeton manquant.' });
  }

  const token = authHeader.split(' ')[1];
  const decoded = verifyJwtToken(token);

  if (!decoded) {
    return res.status(401).json({ error: 'Session expirée ou jeton invalide.' });
  }

  await inMemoryStore.ensureSynced();
  const maxAgeMs = req.path === '/auth/me' || req.method !== 'GET' ? 0 : 1000;
  await inMemoryStore.syncSingleUserSessionFromSanity(decoded.userId, maxAgeMs);

  const user = inMemoryStore.getUserById(decoded.userId);
  if (!user || !user.isActive) {
    return res.status(403).json({ error: 'Utilisateur introuvable ou suspendu.', isBlocked: true });
  }

  if (!inMemoryStore.settings.allowMultipleSessions) {
    if (!decoded.sessionId || !user.activeSessionId || decoded.sessionId !== user.activeSessionId) {
      return res.status(401).json({
        error:
          'Votre session a été fermée car une nouvelle connexion a été effectuée sur ce compte depuis un autre appareil ou navigateur.',
        sessionReplaced: true,
        isSessionRevoked: true,
      });
    }
  }

  req.user = decoded;
  next();
}

export function requireRoles(...allowedRoles: UserRole[]) {
  return (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    if (!req.user) {
      return res.status(401).json({ error: 'Non authentifié.' });
    }

    if (!allowedRoles.includes(req.user.role)) {
      return res.status(403).json({ error: 'Accès refusé pour votre rôle.' });
    }

    next();
  };
}
