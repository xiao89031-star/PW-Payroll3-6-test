/**
 * Resolves backend API URLs cleanly.
 * - When `VITE_API_BASE_URL` is configured, prefixes all backend `/api/...` calls with that URL.
 * - When running on a static-only host such as GitHub Pages (`*.github.io`) without `VITE_API_BASE_URL`,
 *   throws a clear configuration error instead of silently sending API requests to GitHub Pages.
 * - When running on the same origin as the Express server (local dev or full-stack host), uses relative `/api/...`.
 */

export const MISSING_API_BASE_URL_ERROR =
  'Backend API URL is not configured (VITE_API_BASE_URL is missing). GitHub Pages hosts static frontend files only and cannot process Express API or Telegram requests. Configure VITE_API_BASE_URL with your deployed backend URL and rebuild.';

export const INVALID_API_BASE_URL_ERROR =
  'Invalid VITE_API_BASE_URL configuration. Set VITE_API_BASE_URL to your deployed Express backend HTTPS URL (not GitHub Pages).';

export function isStaticFrontendOnlyHost(hostname?: string | null): boolean {
  const lower = String(hostname || '').trim().toLowerCase();
  if (!lower) return false;
  return lower === 'github.io' || lower.endsWith('.github.io');
}

export function getApiConfigurationError(options?: {
  apiBaseUrl?: string | null;
  hostname?: string | null;
}): string | null {
  const rawBase =
    options && 'apiBaseUrl' in options
      ? String(options.apiBaseUrl ?? '').trim()
      : typeof import.meta !== 'undefined' && (import.meta as any).env?.VITE_API_BASE_URL
      ? String((import.meta as any).env.VITE_API_BASE_URL).trim()
      : '';

  if (rawBase) {
    try {
      const parsed = new URL(rawBase);
      if (
        (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') ||
        isStaticFrontendOnlyHost(parsed.hostname)
      ) {
        return INVALID_API_BASE_URL_ERROR;
      }
      return null;
    } catch {
      return INVALID_API_BASE_URL_ERROR;
    }
  }

  const hostname =
    options && 'hostname' in options
      ? String(options.hostname ?? '').trim()
      : typeof window !== 'undefined'
      ? window.location.hostname
      : '';

  if (isStaticFrontendOnlyHost(hostname)) {
    return MISSING_API_BASE_URL_ERROR;
  }

  return null;
}

export function resolveApiUrl(
  path: string,
  options?: {
    apiBaseUrl?: string | null;
    hostname?: string | null;
  }
): string {
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  const configError = getApiConfigurationError(options);
  if (configError) {
    throw new Error(configError);
  }

  const rawBase =
    options && 'apiBaseUrl' in options
      ? String(options.apiBaseUrl ?? '').trim()
      : typeof import.meta !== 'undefined' && (import.meta as any).env?.VITE_API_BASE_URL
      ? String((import.meta as any).env.VITE_API_BASE_URL).trim()
      : '';

  if (!rawBase) return normalizedPath;
  return `${rawBase.replace(/\/+$/, '')}${normalizedPath}`;
}

export function getApiUrl(path: string): string {
  return resolveApiUrl(path);
}
