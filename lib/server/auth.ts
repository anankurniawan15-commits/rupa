import 'server-only';
/** Skema & util auth sisi server (dibangun dari aturan field di lib/validation.ts). */
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { EMAIL_RE, loginSchema, otpSchema, pwError, registerSchema } from '@/lib/validation';

const passwordField = z.string().max(200, 'Kata sandi terlalu panjang.').superRefine((v, ctx) => {
  const e = pwError(v);
  if (e) ctx.addIssue({ code: 'custom', message: e });
});

const emailField = z.string().trim().max(254, 'Email terlalu panjang.').regex(EMAIL_RE, 'Format email belum benar, contoh: nama@email.com.').transform((v) => v.toLowerCase());

export const serverLoginSchema = z.object({
  email: loginSchema.shape.email.max(254).transform((v) => v.toLowerCase()),
  password: loginSchema.shape.pass.max(200),
});

/** registerSchema minus pass2/agree (dicek di klien); field `password` sesuai body dari auth.service. */
export const serverRegisterSchema = z.object({
  name: registerSchema.shape.name.max(80, 'Nama maksimal 80 karakter.'),
  email: emailField,
  phone: registerSchema.shape.phone,
  password: passwordField,
});

export const serverResetSchema = z.object({
  email: emailField,
  code: otpSchema,
  newPassword: passwordField,
});

export const BCRYPT_ROUNDS = 10;

let dummyHash: Promise<string> | null = null;
/** Hash pengganti saat email tidak ditemukan, agar waktu respons login setara. */
export const getDummyHash = () => (dummyHash ??= bcrypt.hash('rupa-dummy-password-0000', BCRYPT_ROUNDS));
