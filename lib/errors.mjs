export class ApiError extends Error {
  constructor(code, status, message) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
    this.status = status;
  }
}

export const errors = {
  invalidInput: (message) => new ApiError('INVALID_INPUT', 400, message),
  invalidJson: (message = 'The request body must be valid JSON.') =>
    new ApiError('INVALID_JSON', 400, message),
  unsupportedMediaType: (message = 'Send the request body as application/json.') =>
    new ApiError('UNSUPPORTED_MEDIA_TYPE', 415, message),
  payloadTooLarge: (message = 'The request body is too large.') =>
    new ApiError('PAYLOAD_TOO_LARGE', 413, message),
  notFound: (message = 'No route matches this path. Use GET /trending, GET /providers, POST /sources, GET /search?q= or GET /series/:slug.') =>
    new ApiError('NOT_FOUND', 404, message),
  methodNotAllowed: (message = 'This route does not accept that HTTP method.') =>
    new ApiError('METHOD_NOT_ALLOWED', 405, message),
  episodeNotFound: (message = 'The episode could not be found upstream.') =>
    new ApiError('EPISODE_NOT_FOUND', 404, message),
  noHlsSource: (message = 'No HLS source was exposed for this episode.') =>
    new ApiError('NO_HLS_SOURCE', 404, message),
  languageUnavailable: (message = 'The requested audio language is not available for this episode.') =>
    new ApiError('LANGUAGE_UNAVAILABLE', 409, message),
  playbackAccessRequired: (message = 'Playback access is required for this episode.') =>
    new ApiError('PLAYBACK_ACCESS_REQUIRED', 403, message),
  serverUnavailable: (message = 'The beta server is not available for this episode.') =>
    new ApiError('SERVER_UNAVAILABLE', 409, message),
  providerNotFound: (message = 'That PM provider is not installed.') =>
    new ApiError('PROVIDER_NOT_FOUND', 404, message),
  providerUnavailable: (message = 'No installed PM provider can resolve this URL.') =>
    new ApiError('PROVIDER_UNAVAILABLE', 503, message),
  subtitleUnavailable: (message = 'The selected subtitle track is not available for this episode.') =>
    new ApiError('SUBTITLE_UNAVAILABLE', 409, message),
  hardsubFailed: (message = 'The hardsub export failed.') =>
    new ApiError('HARDSUB_FAILED', 500, message),
  relayLinkExpired: (message = 'This playback link expired. Resolve the episode again.') =>
    new ApiError('RELAY_LINK_EXPIRED', 410, message),
  rateLimited: (message = 'Too many requests. Slow down and retry shortly.') =>
    new ApiError('RATE_LIMITED', 429, message),
  upstreamFailure: (message = 'The upstream service failed.') =>
    new ApiError('UPSTREAM_FAILURE', 502, message),
  timeout: (message = 'The upstream request timed out.') =>
    new ApiError('TIMEOUT', 504, message),
  internal: (message = 'Unexpected server error.') =>
    new ApiError('INTERNAL_ERROR', 500, message),
};

export function errorPayload(error) {
  return {
    error: {
      code: error.code,
      message: error.message,
    },
  };
}
