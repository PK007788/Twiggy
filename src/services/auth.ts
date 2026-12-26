import { query, withTransaction } from "@/db";
import { resolveCity } from "@/lib/cities";
import {
  generateBearerToken,
  hashBearerToken,
  hashPassword,
  verifyPassword,
} from "@/lib/crypto";
import {
  BadRequestError,
  ConflictError,
  NotFoundError,
  UnauthorizedError,
} from "@/lib/errors";
import type { DietType } from "@/lib/validation";

export interface UserProfile {
  id: string;
  email: string | null;
  name: string;
  isEval: boolean;
  diet: DietType;
  allergens: string[];
  city: string;
  address: string;
  lat: number;
  lng: number;
  budget: number;
  createdAt: string;
}

export interface ApiTokenMetadata {
  id: string;
  label: string;
  createdAt: string;
  lastUsedAt: string | null;
  expiresAt: string | null;
  revokedAt: string | null;
}

interface UserRow {
  id: string;
  email: string | null;
  password_hash?: string | null;
  name: string;
  is_eval: boolean;
  diet: DietType;
  allergens: string[];
  city: string;
  address: string;
  lat: number;
  lng: number;
  default_budget: number;
  created_at: Date | string;
}

function mapUserRow(row: UserRow): UserProfile {
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    isEval: row.is_eval,
    diet: row.diet,
    allergens: row.allergens ?? [],
    city: row.city,
    address: row.address,
    lat: row.lat,
    lng: row.lng,
    budget: row.default_budget,
    createdAt:
      row.created_at instanceof Date
        ? row.created_at.toISOString()
        : String(row.created_at),
  };
}

export async function signupUser(input: {
  email: string;
  password: string;
  name: string;
  city: string;
  address?: string;
  diet: DietType;
  allergens: string[];
  budget: number;
}): Promise<UserProfile> {
  const cityCenter = resolveCity(input.city);
  if (!cityCenter) {
    throw new BadRequestError(`Unsupported city: ${input.city}`);
  }

  const passwordHash = hashPassword(input.password);
  const address = input.address?.trim() || cityCenter.defaultAddress;

  try {
    const result = await query<UserRow>(
      `
      INSERT INTO users (email, password_hash, name, is_eval, diet, allergens, city, address, lat, lng, default_budget)
      VALUES ($1, $2, $3, false, $4::diet_type, $5::text[], $6, $7, $8, $9, $10)
      RETURNING id, email, name, is_eval, diet, allergens, city, address, lat, lng, default_budget, created_at
      `,
      [
        input.email,
        passwordHash,
        input.name,
        input.diet,
        input.allergens,
        cityCenter.name,
        address,
        cityCenter.lat,
        cityCenter.lng,
        input.budget,
      ]
    );
    return mapUserRow(result.rows[0]);
  } catch (err: unknown) {
    const pgErr = err as { code?: string };
    if (pgErr?.code === "23505") {
      throw new ConflictError("An account with this email already exists.");
    }
    throw err;
  }
}

export async function loginUser(input: {
  email: string;
  password: string;
}): Promise<UserProfile> {
  const result = await query<UserRow>(
    `
    SELECT id, email, password_hash, name, is_eval, diet, allergens, city, address, lat, lng, default_budget, created_at
    FROM users
    WHERE email = $1 AND is_eval = false
    LIMIT 1
    `,
    [input.email]
  );

  const row = result.rows[0];
  if (!row || !row.password_hash || !verifyPassword(input.password, row.password_hash)) {
    throw new UnauthorizedError("Invalid email or password.");
  }

  return mapUserRow(row);
}

export async function getUserById(userId: string): Promise<UserProfile | null> {
  const result = await query<UserRow>(
    `
    SELECT id, email, name, is_eval, diet, allergens, city, address, lat, lng, default_budget, created_at
    FROM users
    WHERE id = $1
    LIMIT 1
    `,
    [userId]
  );
  return result.rows[0] ? mapUserRow(result.rows[0]) : null;
}

export async function updateUserProfile(
  userId: string,
  patch: {
    name?: string;
    city?: string;
    address?: string;
    diet?: DietType;
    allergens?: string[];
    budget?: number;
  }
): Promise<UserProfile> {
  const current = await getUserById(userId);
  if (!current) {
    throw new NotFoundError("User not found.");
  }

  let nextCity = current.city;
  let nextLat = current.lat;
  let nextLng = current.lng;
  let nextAddress = patch.address ?? current.address;

  if (patch.city && patch.city !== current.city) {
    const cityCenter = resolveCity(patch.city);
    if (!cityCenter) {
      throw new BadRequestError(`Unsupported city: ${patch.city}`);
    }
    nextCity = cityCenter.name;
    nextLat = cityCenter.lat;
    nextLng = cityCenter.lng;
    if (!patch.address) {
      nextAddress = cityCenter.defaultAddress;
    }
  }

  const result = await query<UserRow>(
    `
    UPDATE users
    SET
      name = $2,
      city = $3,
      address = $4,
      lat = $5,
      lng = $6,
      diet = $7::diet_type,
      allergens = $8::text[],
      default_budget = $9,
      updated_at = now()
    WHERE id = $1
    RETURNING id, email, name, is_eval, diet, allergens, city, address, lat, lng, default_budget, created_at
    `,
    [
      userId,
      patch.name ?? current.name,
      nextCity,
      nextAddress,
      nextLat,
      nextLng,
      patch.diet ?? current.diet,
      patch.allergens ?? current.allergens,
      patch.budget ?? current.budget,
    ]
  );

  return mapUserRow(result.rows[0]);
}

export async function createApiToken(
  userId: string,
  label: string,
  expiresInDays?: number
): Promise<ApiTokenMetadata & { token: string }> {
  const { token, tokenHash } = generateBearerToken();
  const expiresAt = expiresInDays
    ? new Date(Date.now() + expiresInDays * 86_400_000).toISOString()
    : null;

  const result = await query<{
    id: string;
    label: string;
    created_at: Date | string;
    last_used_at: Date | string | null;
    expires_at: Date | string | null;
    revoked_at: Date | string | null;
  }>(
    `
    INSERT INTO api_tokens (user_id, token_hash, label, expires_at)
    VALUES ($1, $2, $3, $4)
    RETURNING id, label, created_at, last_used_at, expires_at, revoked_at
    `,
    [userId, tokenHash, label, expiresAt]
  );

  const row = result.rows[0];
  return {
    id: row.id,
    label: row.label,
    token,
    createdAt:
      row.created_at instanceof Date
        ? row.created_at.toISOString()
        : String(row.created_at),
    lastUsedAt: null,
    expiresAt: row.expires_at
      ? row.expires_at instanceof Date
        ? row.expires_at.toISOString()
        : String(row.expires_at)
      : null,
    revokedAt: null,
  };
}

export async function listApiTokens(
  userId: string
): Promise<ApiTokenMetadata[]> {
  const result = await query<{
    id: string;
    label: string;
    created_at: Date | string;
    last_used_at: Date | string | null;
    expires_at: Date | string | null;
    revoked_at: Date | string | null;
  }>(
    `
    SELECT id, label, created_at, last_used_at, expires_at, revoked_at
    FROM api_tokens
    WHERE user_id = $1
    ORDER BY created_at DESC
    `,
    [userId]
  );

  return result.rows.map((row) => ({
    id: row.id,
    label: row.label,
    createdAt:
      row.created_at instanceof Date
        ? row.created_at.toISOString()
        : String(row.created_at),
    lastUsedAt: row.last_used_at
      ? row.last_used_at instanceof Date
        ? row.last_used_at.toISOString()
        : String(row.last_used_at)
      : null,
    expiresAt: row.expires_at
      ? row.expires_at instanceof Date
        ? row.expires_at.toISOString()
        : String(row.expires_at)
      : null,
    revokedAt: row.revoked_at
      ? row.revoked_at instanceof Date
        ? row.revoked_at.toISOString()
        : String(row.revoked_at)
      : null,
  }));
}

export async function revokeApiToken(
  userId: string,
  tokenId: string
): Promise<void> {
  const result = await query(
    `
    UPDATE api_tokens
    SET revoked_at = now()
    WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL
    `,
    [tokenId, userId]
  );
  if ((result.rowCount ?? 0) === 0) {
    throw new NotFoundError("Token not found or already revoked.");
  }
}

export async function resolveUserFromBearerToken(
  rawToken: string
): Promise<UserProfile | null> {
  const tokenHash = hashBearerToken(rawToken);
  const result = await query<UserRow & { token_id: string }>(
    `
    SELECT
      t.id AS token_id,
      u.id, u.email, u.name, u.is_eval, u.diet, u.allergens,
      u.city, u.address, u.lat, u.lng, u.default_budget, u.created_at
    FROM api_tokens t
    JOIN users u ON u.id = t.user_id
    WHERE t.token_hash = $1
      AND t.revoked_at IS NULL
      AND (t.expires_at IS NULL OR t.expires_at > now())
    LIMIT 1
    `,
    [tokenHash]
  );

  const row = result.rows[0];
  if (!row) return null;

  await query(`UPDATE api_tokens SET last_used_at = now() WHERE id = $1`, [
    row.token_id,
  ]);

  return mapUserRow(row);
}

export async function createEvalUserAndToken(input: {
  diet: DietType;
  allergens: string[];
  city: string;
  budget: number;
}): Promise<{ token: string; user: UserProfile }> {
  const cityCenter = resolveCity(input.city);
  if (!cityCenter) {
    throw new BadRequestError(`Unsupported city: ${input.city}`);
  }

  const { token, tokenHash } = generateBearerToken();

  const user = await withTransaction(async (client) => {
    const userRes = await client.query<UserRow>(
      `
      INSERT INTO users (email, password_hash, name, is_eval, diet, allergens, city, address, lat, lng, default_budget)
      VALUES (NULL, NULL, $1, true, $2::diet_type, $3::text[], $4, $5, $6, $7, $8)
      RETURNING id, email, name, is_eval, diet, allergens, city, address, lat, lng, default_budget, created_at
      `,
      [
        `Eval User (${cityCenter.name})`,
        input.diet,
        input.allergens,
        cityCenter.name,
        cityCenter.defaultAddress,
        cityCenter.lat,
        cityCenter.lng,
        input.budget,
      ]
    );

    const createdUser = userRes.rows[0];

    await client.query(
      `
      INSERT INTO api_tokens (user_id, token_hash, label)
      VALUES ($1, $2, 'eval-token')
      `,
      [createdUser.id, tokenHash]
    );

    return mapUserRow(createdUser);
  });

  return { token, user };
}
