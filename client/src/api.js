import { isLegacyRestaurantPath, legacyCatalogResponse } from './legacyCatalog.js';

const API_URL = (import.meta.env.VITE_API_URL || '').replace(/\/$/, '');
export const apiUrl = path => `${API_URL}/api${path}`;

export async function api(path, options = {}) {
  const canUseCatalogPreview = !options.method || options.method.toUpperCase() === 'GET';
  let response;
  try {
    response = await fetch(apiUrl(path), {
      ...options,
      credentials: 'include',
      headers: {
        ...(options.body ? { 'Content-Type': 'application/json' } : {}),
        ...options.headers
      }
    });
  } catch (error) {
    const preview = canUseCatalogPreview ? legacyCatalogResponse(path) : undefined;
    if (preview !== undefined) return preview;
    throw error;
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
