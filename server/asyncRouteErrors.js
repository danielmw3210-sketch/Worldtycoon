function wrapHandler(handler) {
  if (Array.isArray(handler)) return handler.map(wrapHandler);
  if (typeof handler !== 'function' || handler.constructor.name !== 'AsyncFunction') return handler;
  return (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
}

export function installAsyncRouteErrorHandling(app) {
  for (const method of ['get', 'post', 'put', 'patch', 'delete']) {
    const register = app[method].bind(app);
    app[method] = (route, ...handlers) => register(route, ...handlers.map(wrapHandler));
  }
}
