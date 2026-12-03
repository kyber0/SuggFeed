import { createHmac } from 'node:crypto';
import type { RequestHandler } from 'express';
import { currentSchool, schoolUser } from './school-scope';
import { supabasePlatform } from './supabase';
import {ipKeyGenerator} from 'express-rate-limit';
import '../types';

function sharedBudget(category: 'write' | 'auth' | 'activity' | 'join'): RequestHandler {
  return async (req, res, next) => {
    if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
    const secret = process.env.SESSION_SECRET;
    if (!secret || secret.length < 32 || !process.env.SUPABASE_SERVICE_ROLE_KEY ||
        !(process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL)) {
      res.status(503).json({ success: false, error: 'Request controls unavailable. Please try again later.' });
      return;
    }
    const ip = ipKeyGenerator(req.ip || req.socket.remoteAddress || 'unknown', 56);
    const identities: [string, string, number][] = [
      ['ip', ip, category === 'auth' ? 20 : category === 'activity' ? 2000 : 200],
    ];
    if (req.session?.user?.id) identities.push(['account', req.session.user.id, category === 'auth' ? 20 : category === 'activity' ? 60 : category === 'join' ? 20 : 120]);
    const school = currentSchool();
    if (school) identities.push(['school', school.id, 1000]);
    const budgets = identities.map(([kind, identity, limit]) => ({ category: String(category), kind, identity, limit, windowSeconds: 900 }));
    if (category === 'write' && req.method === 'POST') {
      const action = /^\/api\/(vote|comments)\/[^/]+\/?$/i.exec(req.path)?.[1]?.toLowerCase();
      if (action) {
        const actor = schoolUser(req)?.id;
        budgets.push({ category: action, kind: actor ? 'account' : 'ip', identity: actor || ip, limit: 10, windowSeconds: 3600 });
      }
    }
    try {
      for (const { category, kind, identity, limit, windowSeconds } of budgets) {
        // Constant categories keep paths, invitation tokens and submitted secrets out of storage.
        const key = createHmac('sha256', secret).update(JSON.stringify(['request-budget-v1', category, kind, identity])).digest('hex');
        const { data, error } = await supabasePlatform.rpc('consume_request_budget', {
          p_key: key, p_limit: limit, p_window_seconds: windowSeconds,
        });
        const budget = Array.isArray(data) && data.length === 1 ? data[0] : null;
        if (error || !budget || typeof budget.allowed !== 'boolean' ||
            !Number.isInteger(budget.retry_after) || budget.retry_after < 1 || budget.retry_after > 86400) {
          throw new Error('Request budget unavailable');
        }
        if (!budget.allowed) {
          res.setHeader('Retry-After', String(budget.retry_after));
          res.status(429).json({ success: false, error: 'Too many requests. Please try again later.' });
          return;
        }
      }
      next();
    } catch {
      res.status(503).json({ success: false, error: 'Request controls unavailable. Please try again later.' });
    }
  };
}

export const sharedWriteBudget = sharedBudget('write');
export const sharedAuthBudget = sharedBudget('auth');

export const sharedActivityBudget = sharedBudget('activity');

export const sharedJoinBudget = sharedBudget('join');
export const schoolAuthBudget: RequestHandler = (req, res, next) => {
  if (req.method === 'POST' && req.originalUrl.split('?')[0] === '/schools/join/cspc') return next();
  return sharedAuthBudget(req, res, next);
};
