const LOCALHOST_PATTERN = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i;
const LOCALHOST_FILE_PATTERN = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/api\/files\/.*)$/i;
const OBJECT_ID_PATTERN = /^[a-fA-F0-9]{24}$/;

/**
 * Extracts a single non-localhost HTTP(S) base URL from a potentially comma-separated env value.
 */
const extractSingleUrl = (rawValue, fallbackUrl) => {
  const cleanFallback = String(fallbackUrl || '').trim().replace(/\/+$/, '');
  if (!rawValue || typeof rawValue !== 'string') {
    return cleanFallback;
  }

  const candidates = rawValue
    .split(',')
    .map((item) => item.trim().replace(/\/+$/, ''))
    .filter((item) => /^https?:\/\//i.test(item));

  const nonLocalhost = candidates.find((url) => !LOCALHOST_PATTERN.test(url));
  return nonLocalhost || cleanFallback;
};

/**
 * Returns the production client portal base URL (never a comma-separated CORS list or localhost).
 */
const getClientPortalUrl = () => {
  const raw = process.env.CLIENT_PORTAL_URL || process.env.CLIENT_DOMAIN || process.env.client_domain;
  return extractSingleUrl(raw, 'https://hdiportal.com');
};

/**
 * Returns the production admin portal base URL (never a comma-separated CORS list or localhost).
 */
const getAdminPortalUrl = () => {
  const raw = process.env.ADMIN_PORTAL_URL || process.env.ADMIN_DOMAIN || process.env.admin_domain;
  return extractSingleUrl(raw, 'https://admin.hdiportal.com');
};

/**
 * Returns the backend API origin (used for public /api/files/... download URLs in emails).
 */
const getBackendUrl = (req = null) => {
  const envRaw = process.env.BACKEND_URL || process.env.API_URL || process.env.SERVER_URL;
  if (envRaw && typeof envRaw === 'string') {
    const candidate = extractSingleUrl(envRaw, '');
    if (candidate) {
      return candidate.replace(/\/api\/?$/i, '').replace(/\/+$/, '');
    }
  }

  if (req) {
    const forwardedHost = req.headers?.['x-forwarded-host'];
    const rawHost = forwardedHost || (typeof req.get === 'function' ? req.get('host') : req.headers?.host);
    const host = typeof rawHost === 'string' ? rawHost.split(',')[0].trim() : '';

    if (host && !/^(localhost|127\.0\.0\.1)(:\d+)?$/i.test(host)) {
      const forwardedProto = req.headers?.['x-forwarded-proto'];
      const rawProto = typeof forwardedProto === 'string'
        ? forwardedProto.split(',')[0].trim()
        : req.protocol;
      const isDomain = /[a-zA-Z]/.test(host);
      const proto = rawProto === 'https' || isDomain ? 'https' : (rawProto || 'https');
      return `${proto}://${host}`.replace(/\/+$/, '');
    }
  }

  return 'https://api.hdiportal.com';
};

/**
 * Resolves a file path or localhost file URL into a full backend API download URL.
 */
const buildFileUrl = (filePath, req = null) => {
  if (!filePath || typeof filePath !== 'string') {
    return null;
  }

  const trimmed = filePath.trim();
  if (!trimmed) {
    return null;
  }

  if (/^https?:\/\//i.test(trimmed)) {
    const localhostMatch = trimmed.match(LOCALHOST_FILE_PATTERN);
    if (localhostMatch) {
      return `${getBackendUrl(req)}${localhostMatch[3]}`;
    }
    return trimmed;
  }

  const cleanPath = trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
  return `${getBackendUrl(req)}${cleanPath}`;
};

/**
 * Builds the client portal tracking URL matching hca-frontend routes (/applications/:id/track or /applications).
 */
const buildClientTrackUrl = (applicationIdOrNumber) => {
  const base = getClientPortalUrl();
  if (applicationIdOrNumber && OBJECT_ID_PATTERN.test(String(applicationIdOrNumber).trim())) {
    return `${base}/applications/${String(applicationIdOrNumber).trim()}/track`;
  }
  return `${base}/applications`;
};

module.exports = {
  extractSingleUrl,
  getClientPortalUrl,
  getAdminPortalUrl,
  getBackendUrl,
  buildFileUrl,
  buildClientTrackUrl,
};
