export type QueerpErrorCode =
  | 'UNAUTHORIZED'
  | 'FORBIDDEN'
  | 'NOT_FOUND'
  | 'VALIDATION_ERROR'
  | 'RATE_LIMITED'
  | 'SERVER_ERROR'
  | 'TIMEOUT'
  | 'NETWORK_ERROR'
  | 'SCHEMA_MISMATCH'
  | 'HTTP_ERROR';

export interface QueerpErrorOptions {
  status: number;
  message: string;
  code: QueerpErrorCode;
  retryable?: boolean;
  details?: unknown;
  cause?: unknown;
}

/**
 * Normalized error returned by QueerpClient.
 * Never embeds raw credentials, authorization headers, or sensitive response bodies.
 */
export class QueerpClientError extends Error {
  public readonly status: number;
  public readonly code: QueerpErrorCode;
  public readonly retryable: boolean;
  public readonly details?: unknown;

  constructor(options: QueerpErrorOptions) {
    super(options.message, options.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = 'QueerpClientError';
    this.status = options.status;
    this.code = options.code;
    this.retryable = options.retryable ?? false;
    this.details = options.details;
  }
}

export function mapHttpStatusToErrorCode(status: number): {
  code: QueerpErrorCode;
  retryable: boolean;
  fallbackMessage: string;
} {
  if (status === 401) {
    return {
      code: 'UNAUTHORIZED',
      retryable: false,
      fallbackMessage: 'Authentication required or session expired',
    };
  }
  if (status === 403) {
    return {
      code: 'FORBIDDEN',
      retryable: false,
      fallbackMessage: 'Access denied for this business or permission',
    };
  }
  if (status === 404) {
    return {
      code: 'NOT_FOUND',
      retryable: false,
      fallbackMessage: 'Requested resource was not found',
    };
  }
  if (status === 400 || status === 422) {
    return {
      code: 'VALIDATION_ERROR',
      retryable: false,
      fallbackMessage: 'Invalid request parameters',
    };
  }
  if (status === 429) {
    return {
      code: 'RATE_LIMITED',
      retryable: true,
      fallbackMessage: 'QueERP rate limit exceeded; please retry shortly',
    };
  }
  if (status >= 500) {
    return {
      code: 'SERVER_ERROR',
      retryable: true,
      fallbackMessage: `QueERP upstream error (HTTP ${status})`,
    };
  }
  return {
    code: 'HTTP_ERROR',
    retryable: false,
    fallbackMessage: `QueERP request failed (HTTP ${status})`,
  };
}
