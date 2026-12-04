import { L2Client } from './client.js';

const READ_ONLY_ROUTES = [
  '/api/l2/status',
  '/api/l2/blocks',
  '/api/l2/anchors',
  '/api/l2/validators',
  '/api/l2/provers',
  '/api/l2/collections',
  '/api/l2/supply',
  '/api/l2/bridge/status'
];

const sendError = (res, error) => {
  const status = Number.isInteger(error.status) ? error.status : 502;
  res.status(status).json({ error: error.message || 'L2 request failed' });
};

export function registerL2ProxyRoutes(app, { requireSessionUser, client = new L2Client() }) {
  const accountFor = async (req, res) => {
    const username = requireSessionUser(req, res);
    if (!username) return null;
    return client.ensureRegistered(username);
  };

  for (const route of READ_ONLY_ROUTES) {
    app.get(route, async (req, res) => {
      try {
        const suffix = req.originalUrl.slice(route.length);
        res.json(await client.request(`${route}${suffix}`));
      } catch (error) {
        sendError(res, error);
      }
    });
  }

  app.get('/api/l2/account', async (req, res) => {
    try {
      const account = await accountFor(req, res);
      if (account) res.json(account);
    } catch (error) {
      sendError(res, error);
    }
  });

  app.get('/api/l2/address/:address', async (req, res) => {
    try {
      const account = await accountFor(req, res);
      if (!account) return;
      if (req.params.address !== account.address) {
        return res.status(403).json({ error: "Cannot inspect another player's L2 account" });
      }
      res.json(await client.request(`/api/l2/address/${encodeURIComponent(account.address)}`));
    } catch (error) {
      sendError(res, error);
    }
  });

  app.get('/api/l2/game/docs/:namespace/:id?', async (req, res) => {
    try {
      const account = await accountFor(req, res);
      if (!account) return;
      if (req.query.owner && req.query.owner !== account.address) {
        return res.status(403).json({ error: "Cannot inspect another player's L2 documents" });
      }
      const suffix = req.params.id
        ? `/${encodeURIComponent(req.params.id)}`
        : `?owner=${encodeURIComponent(account.address)}`;
      const result = await client.request(
        `/api/l2/game/docs/${encodeURIComponent(req.params.namespace)}${suffix}`
      );
      res.json(result);
    } catch (error) {
      sendError(res, error);
    }
  });

  app.get('/api/l2/game/actions', async (req, res) => {
    try {
      const account = await accountFor(req, res);
      if (!account) return;
      const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 50));
      res.json(await client.request(
        `/api/l2/game/actions/${encodeURIComponent(account.address)}?limit=${limit}`
      ));
    } catch (error) {
      sendError(res, error);
    }
  });
}

export function registerL2LayerGuard(app) {
  app.use('/api', (req, res, next) => {
    const layer = String(req.get('X-Game-Layer') || '').toLowerCase();
    if (layer !== 'l2' || req.path.startsWith('/l2/') || req.path === '/auth/login' ||
        req.path === '/auth/register' || req.path === '/auth/me') {
      return next();
    }
    return res.status(501).json({
      error: 'This gameplay action is not yet supported in isolated L2 mode. No L1 game state was changed.'
    });
  });
}
