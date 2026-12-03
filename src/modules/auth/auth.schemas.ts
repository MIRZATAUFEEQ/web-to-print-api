import { z } from "zod";

/**
 * Zod validation schema for customer signup payloads.
 * Unknown fields (such as `role`) are stripped so signup can never escalate privileges.
 */
export const signupSchema = z.object({
  email: z
    .string()
    .trim()
    .email()
    .transform((value) => value.toLowerCase()),
  password: z.string().min(8).max(128),
  full_name: z.string().trim().min(1).max(120).optional(),
  phone: z.string().trim().min(3).max(40).optional(),
  organization_name: z.string().trim().min(1).max(160).optional(),
});

/**
 * Zod validation schema for email/password login payloads.
 */
export const loginSchema = z.object({
  email: z
    .string()
    .trim()
    .email()
    .transform((value) => value.toLowerCase()),
  password: z.string().min(1).max(128),
});

/**
 * Zod validation schema for refresh token exchange payloads.
 */
export const refreshSchema = z.object({
  refresh_token: z.string().trim().min(1),
});

/**
 * Zod validation schema for updating the authenticated user's profile and organization.
 */
export const updateMeSchema = z.object({
  full_name: z.string().trim().min(1).max(120).optional(),
  phone: z.string().trim().min(3).max(40).nullable().optional(),
  organization: z
    .object({
      name: z.string().trim().min(1).max(160).optional(),
      billing_email: z.string().trim().email().nullable().optional(),
      tax_number: z.string().trim().min(1).max(64).nullable().optional(),
    })
    .optional(),
});

export type SignupInput = z.infer<typeof signupSchema>;
export type LoginInput = z.infer<typeof loginSchema>;
export type RefreshInput = z.infer<typeof refreshSchema>;
export type UpdateMeInput = z.infer<typeof updateMeSchema>;
