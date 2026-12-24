import type { Request, Response } from 'express';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

const { logError } = vi.hoisted(() => ({ logError: vi.fn() }));
vi.mock('@aiolivetv/core', async () => {
  const constants = await import('../../../core/src/utils/constants.js');
  return {
    constants,
    APIError: constants.APIError,
    XtreamProviderError: constants.XtreamProviderError,
    XtreamDiagnosticSchema: constants.XtreamDiagnosticSchema,
    createLogger: () => ({ error: logError }),
    StremioTransformer: { createDynamicError: vi.fn() },
  };
});

import { APIError, constants, XtreamProviderError } from '@aiolivetv/core';
import { errorMiddleware } from './errors.js';

const xtreamRequest = {
  originalUrl: '/builtins/live-tv/xtream/config/catalog/tv/channels.json',
} as Request;
function response() {
  const json = vi.fn();
  const setHeader = vi.fn();
  const res = { status: vi.fn(), json, setHeader };
  res.status.mockReturnValue(res);
  return res;
}

describe('error middleware logging', () => {
  beforeEach(() => vi.clearAllMocks());

  it('logs an unexpected error once with its original stack and preserves the 500 response', () => {
    const error = new Error('Upstream unavailable');
    const res = response();
    errorMiddleware(error, {} as Request, res as unknown as Response, vi.fn());
    expect(logError).toHaveBeenCalledOnce();
    expect(logError).toHaveBeenCalledWith(error);
    expect(logError.mock.calls[0][0].stack).toContain('Upstream unavailable');
    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        success: false,
        error: {
          code: 'INTERNAL_SERVER_ERROR',
          message: 'An unexpected error occurred',
        },
      })
    );
  });

  it('exposes sanitized upstream diagnostics only for Xtream provider errors', () => {
    const res = response();
    const diagnostic = {
      sourceRef: 'a'.repeat(64),
      operation: 'get_profile' as const,
      failureCode: 'rate_limited' as const,
      upstreamStatus: 429,
      attemptOutcome: 'upstream_called' as const,
    };
    const error = new XtreamProviderError('Xtream: rate_limited', {
      ...diagnostic,
      detail: 'private',
    } as typeof diagnostic);
    errorMiddleware(error, xtreamRequest, res as unknown as Response, vi.fn());
    expect(res.setHeader).toHaveBeenCalledWith(
      'X-AIOLiveTV-Upstream',
      expect.any(String)
    );
    const [, value] = vi.mocked(res.setHeader).mock.calls[0];
    expect(JSON.parse(value)).toEqual(diagnostic);
    const publicResponse = response();
    errorMiddleware(
      error,
      { originalUrl: '/stremio/manifest.json' } as Request,
      publicResponse as unknown as Response,
      vi.fn()
    );
    expect(publicResponse.setHeader).not.toHaveBeenCalled();
  });

  it('rejects invalid diagnostics and unrelated API errors carrying a diagnostic', () => {
    const diagnostic = {
      sourceRef: 'a'.repeat(64),
      operation: 'get_profile',
      failureCode: 'network',
      attemptOutcome: 'upstream_called',
    } as const;
    const malformed = new XtreamProviderError('Unavailable', {
      ...diagnostic,
      sourceRef: 'private',
    });
    const unrelated = Object.assign(
      new APIError(constants.ErrorCode.INTERNAL_SERVER_ERROR),
      { diagnostic }
    );
    for (const error of [malformed, unrelated]) {
      const res = response();
      errorMiddleware(
        error,
        xtreamRequest,
        res as unknown as Response,
        vi.fn()
      );
      expect(res.setHeader).not.toHaveBeenCalled();
    }
  });
  it('does not log expected API errors', () => {
    const res = response();
    errorMiddleware(
      new APIError(constants.ErrorCode.INTERNAL_SERVER_ERROR),
      {} as Request,
      res as unknown as Response,
      vi.fn()
    );
    expect(logError).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(500);
  });

  it('preserves validation responses without unexpected error logs', () => {
    const parsed = z.string().safeParse(1);
    if (parsed.success) throw new Error('Expected invalid input');
    const res = response();
    errorMiddleware(
      parsed.error,
      {} as Request,
      res as unknown as Response,
      vi.fn()
    );
    expect(logError).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        success: false,
        error: expect.objectContaining({ message: 'Invalid Request' }),
      })
    );
  });
});
