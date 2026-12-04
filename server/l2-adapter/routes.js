import { L2Client } from './client.js';
import { L2GameplayAdapter } from './gameplay.js';

const READ_ONLY_ROUTES = [
  '/api/l2/status',
  '/api/l2/blocks',
  '/api/l2/anchors',
  '/api/l2/validators',
  '/api/l2/provers',
  '/api/l2/checkpoints',
  '/api/l2/collections',
  '/api/l2/supply',
  '/api/l2/bridge/status'
];

const sendProxyError = (res, error, fallback = 502) => {
  const status = Number.isInteger(error.status) ? error.status : fallback;
  res.status(status).json({ error: error.message || 'L2 request failed' });
};

const sendError = (res, error) => {
  sendProxyError(res, error);
};

export function registerL2ProxyRoutes(app, { requireSessionUser, client = new L2Client(), gameplay = new L2GameplayAdapter({ client }) }) {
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

  app.get('/api/l2/address/:address/nfts', async (req, res) => {
    try {
      const account = await accountFor(req, res);
      if (!account) return;
      if (req.params.address !== account.address) {
        return res.status(403).json({ error: "Cannot inspect another player's L2 NFTs" });
      }
      res.json(await client.request(`/api/l2/address/${encodeURIComponent(account.address)}/nfts`));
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

  app.get('/api/l2/bridge/deposit-address', async (req, res) => {
    try {
      const account = await accountFor(req, res);
      if (!account) return;
      res.json(await client.request(`/api/l2/bridge/deposit-address?address=${encodeURIComponent(account.address)}`));
    } catch (error) {
      sendError(res, error);
    }
  });

  app.get('/api/l2/bridge/exits', async (req, res) => {
    try {
      const account = await accountFor(req, res);
      if (!account) return;
      const exits = await client.request('/api/l2/bridge/exits');
      res.json(exits.filter(exit => exit.from === account.address));
    } catch (error) {
      sendError(res, error);
    }
  });

  app.get('/api/l2/market/listings', async (req, res) => {
    try {
      const username = requireSessionUser(req, res);
      if (!username) return;
      res.json(await client.request('/api/l2/game/docs/listings'));
    } catch (error) {
      sendError(res, error);
    }
  });

  app.post('/api/l2/actions/:operation', async (req, res) => {
    try {
      const username = requireSessionUser(req, res);
      if (!username) return;
      res.json(await gameplay.hubAction(req.params.operation, username, req.body || {}));
    } catch (error) {
      sendProxyError(res, error, 400);
    }
  });
}

export function registerL2LayerGuard(app, { requireSessionUser, client = new L2Client(), gameplay = new L2GameplayAdapter({ client }) }) {
  app.use('/api', async (req, res, next) => {
    const layer = String(req.get('X-Game-Layer') || '').toLowerCase();
    if (layer !== 'l2' || req.path.startsWith('/l2/') || req.path === '/auth/login' ||
        req.path === '/auth/register' || req.path === '/auth/me') {
      return next();
    }
    const username = requireSessionUser(req, res);
    if (!username) return;
    try {
      const account = await client.ensureRegistered(username);
      const result = ['GET', 'HEAD'].includes(req.method)
        ? await gameplay.read(req, username, account.address)
        : await gameplay.mutate(req, username, account.address);
      if (result === null) {
        return res.status(req.method === 'GET' || req.method === 'HEAD' ? 404 : 501).json({
          error: req.method === 'GET' || req.method === 'HEAD'
            ? 'This view is not available in L2 mode.'
            : 'This gameplay action is not yet supported in isolated L2 mode. No L1 game state was changed.'
        });
      }
      res.json(result);
    } catch (error) {
      sendProxyError(res, error, 400);
    }
  });
}
