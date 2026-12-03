import { isLegacyRestaurantPath, legacyCatalogResponse } from './legacyCatalog.js';

const API_URL = (import.meta.env.VITE_API_URL || '').replace(/\/$/, '');
const API_TIMEOUT_MS = 20000;
export const apiUrl = path => `${API_URL}/api${path}`;

export async function api(path, options = {}) {
  const canUseCatalogPreview = !options.method || options.method.toUpperCase() === 'GET';
  let response;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), API_TIMEOUT_MS);
  const abortFromCaller = () => controller.abort(options.signal?.reason);
  options.signal?.addEventListener('abort', abortFromCaller, { once: true });
  try {
    response = await fetch(apiUrl(path), {
      ...options,
      signal: controller.signal,
      credentials: 'include',
      headers: {
        ...(options.body ? { 'Content-Type': 'application/json' } : {}),
        ...options.headers
      }
    });
  } catch (error) {
    const preview = canUseCatalogPreview ? legacyCatalogResponse(path) : undefined;
    if (preview !== undefined) return preview;
    if (controller.signal.aborted && !options.signal?.aborted) {
      throw new Error('The server took too long to respond. Please try again.');
    }
    throw error;
  } finally {
    clearTimeout(timeout);
    options.signal?.removeEventListener('abort', abortFromCaller);
  }
  if (response.status === 204) return null;
  const contentType = response.headers.get('content-type') || '';
  let data;
  if (contentType.toLowerCase().includes('application/json')) {
    try {
      data = await response.json();
    } catch {
      data = undefined;
    }
  }
  if (data === undefined) {
    const preview = canUseCatalogPreview ? legacyCatalogResponse(path) : undefined;
    if (preview !== undefined) return preview;
    throw new Error('The server returned an invalid response. Please try again shortly.');
  }
  if (!response.ok) {
    if (canUseCatalogPreview && (response.status === 503 || isLegacyRestaurantPath(path))) {
      const preview = legacyCatalogResponse(path);
      if (preview !== undefined) return preview;
    }
    const error = new Error(data.message || `Request failed (${response.status}).`);
    error.status = response.status;
    error.code = data.databaseIssue || data.code || '';
    throw error;
  }
  return data;
}

export const imageUrl = value => {
  if (!value) return '';
  if (/^(https?:)?\/\//i.test(value)) return value;
  return value.startsWith('/') ? value : `/${value}`;
};
