const JSON_MEDIA_TYPE = /(?:application\/json|\+json)(?:\s*;|$)/i;
const DEFAULT_GAME_SERVER_URL = 'https://me.tail6f9a35.ts.net:10000';
const installedMarker = Symbol.for('worldtycoon.apiClient.installed');
export const L2_EXPERIMENT_ENABLED = import.meta.env?.VITE_ENABLE_L2_EXPERIMENT === 'true';

function isApiRequest(input, pageOrigin) {
  const rawUrl = typeof input === 'string' ? input : input.url;
  const url = new URL(rawUrl, pageOrigin);
  return url.pathname === '/api' || url.pathname.startsWith('/api/');
}

function errorResponse(response, message) {
  return new Response(JSON.stringify({ error: message }), {
    status: response.ok ? 502 : response.status,
    statusText: response.ok ? 'Bad Gateway' : response.statusText,
    headers: { 'Content-Type': 'application/json; charset=utf-8' }
  });
}

async function validateApiResponse(response) {
  if (response.status === 204) return response;
  const contentType = response.headers.get('content-type') || '';
  if (!JSON_MEDIA_TYPE.test(contentType)) {
    const message = response.ok
      ? 'The game server returned a non-JSON response. Check the configured WORLD_TYCOON_SERVER_URL.'
      : `The game server returned HTTP ${response.status} without a JSON error message.`;
    return errorResponse(response, message);
  }

  try {
    JSON.parse(await response.clone().text());
    return response;
  } catch {
    const message = response.ok
      ? 'The game server returned invalid JSON. Check the server URL and server logs.'
      : `The game server returned an invalid JSON error response (HTTP ${response.status}).`;
    return errorResponse(response, message);
  }
}

export function resolveApiBaseUrl({ desktopApiBaseUrl, pageOrigin }) {
  const candidate = desktopApiBaseUrl || pageOrigin;
  if (!candidate) throw new Error('The game API base URL is not configured.');

  let url;
  try {
    url = new URL(candidate);
  } catch {
    throw new Error('The configured game API base URL is invalid.');
  }
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password ||
      url.pathname !== '/' || url.search || url.hash) {
    throw new Error('The configured game API base URL must be an HTTP(S) origin.');
  }
  return url.origin;
}

export function createApiFetch({ fetchImpl, apiBaseUrl, pageOrigin }) {
  const baseUrl = resolveApiBaseUrl({ desktopApiBaseUrl: apiBaseUrl, pageOrigin });
  return async (input, init) => {
    if (!isApiRequest(input, pageOrigin || baseUrl)) return fetchImpl(input, init);

    const rawUrl = typeof input === 'string' ? input : input.url;
    const requestUrl = new URL(rawUrl, pageOrigin || baseUrl);
    const targetUrl = new URL(`${requestUrl.pathname}${requestUrl.search}${requestUrl.hash}`, baseUrl);
    const requestHeaders = init?.headers ||
      (typeof Request !== 'undefined' && input instanceof Request ? input.headers : undefined);
    const headers = new Headers(requestHeaders);
    if (L2_EXPERIMENT_ENABLED && globalThis.window?.localStorage?.getItem('gameLayer') === 'l2' &&
        !requestUrl.pathname.startsWith('/api/auth/') && requestUrl.pathname !== '/api/auth/me' &&
        !requestUrl.pathname.startsWith('/api/l2/')) {
      headers.set('X-Game-Layer', 'l2');
    }

    let response;
    try {
      response = await fetchImpl(targetUrl.href, { ...init, headers });
    } catch {
      throw new Error(`Unable to reach the Worldtycoon API at ${baseUrl}. Check your connection and server configuration.`);
    }
    return validateApiResponse(response);
  };
}

export function installApiClient(windowObject = window, configuredApiBaseUrl) {
  if (windowObject[installedMarker]) return windowObject.fetch;
  const originalFetch = windowObject.fetch.bind(windowObject);
  const apiBaseUrl = configuredApiBaseUrl || windowObject.numistaDesktop?.apiBaseUrl ||
    (windowObject.numistaDesktop ? DEFAULT_GAME_SERVER_URL : windowObject.location.origin);
  windowObject.fetch = createApiFetch({
    fetchImpl: originalFetch,
    apiBaseUrl,
    pageOrigin: windowObject.location.origin
  });
  windowObject[installedMarker] = true;
  return windowObject.fetch;
}

export async function readApiJson(response) {
  const contentType = response.headers.get('content-type') || '';
  if (!JSON_MEDIA_TYPE.test(contentType)) {
    throw new Error('The server response was not JSON. Check the configured game server URL.');
  }

  const text = await response.text();
  let data = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      throw new Error('The server returned invalid JSON. Please try again or contact the server administrator.');
    }
  }

  if (!response.ok) {
    const error = new Error(data?.error || `The server request failed (HTTP ${response.status}).`);
    error.status = response.status;
    throw error;
  }
  return data;
}

export async function requestApiJson(path, init) {
  const response = await window.fetch(path, init);
  return readApiJson(response);
}
