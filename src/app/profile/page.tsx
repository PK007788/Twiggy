"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { CITY_NAMES, KNOWN_ALLERGENS } from "@/lib/cities";

interface ProfileData {
  id: string;
  email: string | null;
  name: string;
  diet: string;
  allergens: string[];
  city: string;
  address: string;
  budget: number;
}

interface TokenMeta {
  id: string;
  label: string;
  createdAt: string;
  lastUsedAt: string | null;
  expiresAt: string | null;
  revokedAt: string | null;
}

export default function ProfilePage() {
  const router = useRouter();
  const [user, setUser] = useState<ProfileData | null>(null);
  const [tokens, setTokens] = useState<TokenMeta[]>([]);
  const [loading, setLoading] = useState(true);
  const [unauth, setUnauth] = useState(false);

  const [name, setName] = useState("");
  const [city, setCity] = useState("Bengaluru");
  const [address, setAddress] = useState("");
  const [diet, setDiet] = useState("veg");
  const [allergens, setAllergens] = useState<string[]>([]);
  const [budget, setBudget] = useState("500");

  const [tokenLabel, setTokenLabel] = useState("MCP Client");
  const [newPlainToken, setNewPlainToken] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function loadAll() {
    setLoading(true);
    try {
      const pRes = await fetch("/api/profile");
      if (pRes.status === 401) {
        setUnauth(true);
        return;
      }
      const pData = await pRes.json();
      if (!pRes.ok) {
        setError(pData.error?.message ?? "Failed to load profile");
        return;
      }
      const u: ProfileData = pData.user;
      setUser(u);
      setName(u.name);
      setCity(u.city);
      setAddress(u.address);
      setDiet(u.diet);
      setAllergens(u.allergens);
      setBudget(String(u.budget));

      const tRes = await fetch("/api/tokens");
      if (tRes.ok) {
        const tData = await tRes.json();
        setTokens(tData.tokens ?? []);
      }
    } catch {
      setError("Failed to reach server.");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadAll();
  }, []);

  function toggleAllergen(item: string) {
    setAllergens((prev) =>
      prev.includes(item) ? prev.filter((a) => a !== item) : [...prev, item]
    );
  }

  async function saveProfile(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setStatusMsg(null);
    const res = await fetch("/api/profile", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name,
        city,
        address,
        diet,
        allergens,
        budget: Number(budget),
      }),
    });
    const data = await res.json();
    if (!res.ok) {
      setError(data.error?.message ?? "Update failed.");
      return;
    }
    setUser(data.user);
    setAddress(data.user.address);
    setStatusMsg("Profile saved.");
  }

  async function createToken(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setNewPlainToken(null);
    const res = await fetch("/api/tokens", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ label: tokenLabel }),
    });
    const data = await res.json();
    if (!res.ok) {
      setError(data.error?.message ?? "Could not create token.");
      return;
    }
    setNewPlainToken(data.token.token);
    await loadAll();
  }

  async function revokeToken(id: string) {
    await fetch(`/api/tokens/${id}`, { method: "DELETE" });
    await loadAll();
  }

  async function handleLogout() {
    await fetch("/api/auth/logout", { method: "POST" });
    router.push("/login");
    router.refresh();
  }

  if (loading) {
    return <p className="text-sm text-zinc-600">Loading profile...</p>;
  }

  if (unauth) {
    return (
      <div className="mx-auto max-w-md rounded-2xl border border-zinc-200 bg-white p-8 text-center shadow-sm">
        <h1 className="text-xl font-bold text-zinc-900">Sign in required</h1>
        <p className="mt-2 text-sm text-zinc-600">
          Log in or create an account to manage your dietary profile and MCP
          bearer tokens.
        </p>
        <div className="mt-5 flex justify-center gap-3">
          <Link
            href="/login"
            className="rounded-lg bg-orange-600 px-4 py-2 text-sm font-medium text-white"
          >
            Log in
          </Link>
          <Link
            href="/signup"
            className="rounded-lg border border-zinc-300 px-4 py-2 text-sm font-medium text-zinc-800"
          >
            Sign up
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div className="grid gap-8 md:grid-cols-2">
      <section className="rounded-2xl border border-zinc-200 bg-white p-6 shadow-sm">
        <div className="flex items-center justify-between">
          <div>
            <h1 className="text-xl font-bold text-zinc-900">Dietary Profile</h1>
            <p className="text-xs text-zinc-500">{user?.email}</p>
          </div>
          <button
            onClick={handleLogout}
            className="rounded-md border border-zinc-300 px-3 py-1 text-xs font-medium text-zinc-700 hover:bg-zinc-50"
          >
            Log out
          </button>
        </div>

        {error && (
          <div className="mt-4 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
            {error}
          </div>
        )}
        {statusMsg && (
          <div className="mt-4 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-700">
            {statusMsg}
          </div>
        )}

        <form onSubmit={saveProfile} className="mt-5 space-y-4">
          <div>
            <label className="block text-sm font-medium text-zinc-700">Name</label>
            <input
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="mt-1 w-full rounded-lg border border-zinc-300 px-3 py-2 text-sm"
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-sm font-medium text-zinc-700">City</label>
              <select
                value={city}
                onChange={(e) => setCity(e.target.value)}
                className="mt-1 w-full rounded-lg border border-zinc-300 px-3 py-2 text-sm"
              >
                {CITY_NAMES.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-sm font-medium text-zinc-700">
                Default budget (₹)
              </label>
              <input
                type="number"
                min={50}
                required
                value={budget}
                onChange={(e) => setBudget(e.target.value)}
                className="mt-1 w-full rounded-lg border border-zinc-300 px-3 py-2 text-sm"
              />
            </div>
          </div>

          <div>
            <label className="block text-sm font-medium text-zinc-700">
              Delivery address
            </label>
            <input
              required
              value={address}
              onChange={(e) => setAddress(e.target.value)}
              className="mt-1 w-full rounded-lg border border-zinc-300 px-3 py-2 text-sm"
            />
          </div>

          <div>
            <label className="block text-sm font-medium text-zinc-700">Diet</label>
            <select
              value={diet}
              onChange={(e) => setDiet(e.target.value)}
              className="mt-1 w-full rounded-lg border border-zinc-300 px-3 py-2 text-sm"
            >
              <option value="veg">Vegetarian (veg only)</option>
              <option value="jain">Jain (veg + Jain-friendly)</option>
              <option value="eggetarian">Eggetarian (veg + egg)</option>
              <option value="nonveg">Non-veg (all)</option>
            </select>
          </div>

          <div>
            <span className="block text-sm font-medium text-zinc-700">
              Allergens
            </span>
            <div className="mt-2 flex flex-wrap gap-2">
              {KNOWN_ALLERGENS.map((item) => {
                const checked = allergens.includes(item);
                return (
                  <button
                    type="button"
                    key={item}
                    onClick={() => toggleAllergen(item)}
                    className={`rounded-full border px-3 py-1 text-xs font-medium ${
                      checked
                        ? "border-orange-600 bg-orange-50 text-orange-700"
                        : "border-zinc-300 bg-white text-zinc-700"
                    }`}
                  >
                    {item}
                  </button>
                );
              })}
            </div>
          </div>

          <button
            type="submit"
            className="w-full rounded-lg bg-orange-600 py-2 text-sm font-semibold text-white hover:bg-orange-700"
          >
            Save profile
          </button>
        </form>
      </section>

      <section className="rounded-2xl border border-zinc-200 bg-white p-6 shadow-sm">
        <h2 className="text-xl font-bold text-zinc-900">API / MCP Bearer Tokens</h2>
        <p className="mt-1 text-sm text-zinc-600">
          Tokens are shown once on creation and stored only as SHA-256 hashes.
        </p>

        <form onSubmit={createToken} className="mt-4 flex gap-2">
          <input
            required
            value={tokenLabel}
            onChange={(e) => setTokenLabel(e.target.value)}
            className="flex-1 rounded-lg border border-zinc-300 px-3 py-2 text-sm"
            placeholder="Token label"
          />
          <button
            type="submit"
            className="rounded-lg bg-zinc-900 px-4 py-2 text-sm font-medium text-white hover:bg-zinc-800"
          >
            Generate
          </button>
        </form>

        {newPlainToken && (
          <div className="mt-4 rounded-lg border border-amber-300 bg-amber-50 p-3">
            <p className="text-xs font-semibold text-amber-900">
              Copy this token now — it will never be shown again:
            </p>
            <code className="mt-1 block break-all rounded bg-white p-2 text-xs text-zinc-900">
              {newPlainToken}
            </code>
          </div>
        )}

        <ul className="mt-5 divide-y divide-zinc-200">
          {tokens.length === 0 && (
            <li className="py-4 text-sm text-zinc-500">No tokens generated yet.</li>
          )}
          {tokens.map((t) => (
            <li key={t.id} className="flex items-center justify-between py-3">
              <div>
                <p className="text-sm font-medium text-zinc-900">{t.label}</p>
                <p className="text-xs text-zinc-500">
                  Created {new Date(t.createdAt).toLocaleDateString()}
                  {t.revokedAt ? " · Revoked" : ""}
                </p>
              </div>
              {!t.revokedAt && (
                <button
                  onClick={() => revokeToken(t.id)}
                  className="rounded border border-red-200 px-2.5 py-1 text-xs font-medium text-red-600 hover:bg-red-50"
                >
                  Revoke
                </button>
              )}
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
