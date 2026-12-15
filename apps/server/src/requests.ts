import type { FastifyRequest } from 'fastify';
import { z } from 'zod';
import { VEHICLE_KINDS } from '@evro/core';
import { UserError } from './upstream.ts';

/** What requests are made of, and how they are checked. */

export const latLng = z.object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180) });
export const language = z.enum(['en-IN', 'hi-IN']).default('en-IN');
/** Older pages that are still open do not say what is driven. */
export const vehicle = z.enum(VEHICLE_KINDS).default('ambulance');
export const queryPoint = z.object({ lat: z.coerce.number().min(-90).max(90), lng: z.coerce.number().min(-180).max(180), lang: language });
export const uuid = z.uuid();

export function parse<T extends z.ZodType>(schema: T, value: unknown): z.output<T> {
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  throw new UserError(400, 'invalid', result.error.issues.map((i) => `${i.path.join('.') || 'request'}: ${i.message}`).join('; '));
}

/** Other websites cannot send this header, so they cannot use the server from a visitor's browser. */
export function fromApp(req: FastifyRequest): void {
  if (req.headers['x-evro-client'] !== 'web') throw new UserError(401, 'unknown_client', 'This request did not come from the EVRO app.');
}
