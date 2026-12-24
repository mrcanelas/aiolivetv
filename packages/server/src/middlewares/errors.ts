import { Request, Response, NextFunction } from 'express';
import {
  createLogger,
  APIError,
  XtreamProviderError,
  XtreamDiagnosticSchema,
  constants,
  StremioTransformer,
} from '@aiolivetv/core';
import { createResponse } from '../utils/responses.js';
import { ZodError } from 'zod';

const logger = createLogger('server');

export const errorMiddleware = (
  err: Error,
  req: Request,
  res: Response,
  next: NextFunction
) => {
  if (!err) {
    next();
    return;
  }

  let error;
  if (!(err instanceof APIError) && !(err instanceof ZodError)) {
    // log unexpected errors
    logger.error(err);
    error = new APIError(constants.ErrorCode.INTERNAL_SERVER_ERROR);
  } else {
    error = err;
  }
  if (error instanceof ZodError) {
    res.status(400).json(
      createResponse({
        success: false,
        error: {
          code: constants.ErrorCode.BAD_REQUEST,
          message: 'Invalid Request',
          issues: JSON.parse(error.message),
        },
      })
    );
    return;
  }
  if (error.code === constants.ErrorCode.RATE_LIMIT_EXCEEDED) {
    const stremioResourceRequestRegex =
      /^\/stremio\/[0-9a-fA-F-]{36}\/[A-Za-z0-9+/=]+\/(stream|meta|addon_catalog|subtitles|catalog)\/[^/]+\/[^/]+(?:\/[^/]+)?\.json\/?$/;
    const resource = stremioResourceRequestRegex.exec(req.originalUrl);
    if (resource) {
      res.json(
        StremioTransformer.createDynamicError(
          resource[1] as
            | 'stream'
            | 'meta'
            | 'addon_catalog'
            | 'subtitles'
            | 'catalog',
          {
            errorDescription: 'Rate Limit Exceeded',
          }
        )
      );
      return;
    }
  }

  // Builtins are called over HTTP by the core wrapper, which only sees the
  // status and body. Forward the validated, credential-free diagnostic so the
  // catalog log can explain the failure without leaking provider payloads.
  if (
    req.originalUrl?.startsWith('/builtins/live-tv/xtream/') &&
    error instanceof XtreamProviderError
  ) {
    const diagnostic = XtreamDiagnosticSchema.safeParse(error.diagnostic);
    if (diagnostic.success)
      res.setHeader('X-AIOLiveTV-Upstream', JSON.stringify(diagnostic.data));
  }
  res.status(error.statusCode).json(
    createResponse({
      success: false,
      error: {
        code: error.code,
        message: error.message,
      },
    })
  );
  return;
};
