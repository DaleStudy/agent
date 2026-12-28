import { z } from "zod";
export const user = z.object({ login: z.string(), type: z.string() });
export const comment = z.object({
  id: z.number().int().positive(),
  user: user.nullable(),
  created_at: z.string(),
  body: z.string().nullish(),
  issue_url: z.string().optional(),
  pull_request_url: z.string().optional(),
});
export const request = z.object({
  event: z.string(),
  requested_reviewer: user.nullish(),
  requested_team: z.object({ slug: z.string() }).nullish(),
});
export const assignment = z.object({
  users: z.array(user),
  teams: z.array(z.object({ slug: z.string() })),
});
