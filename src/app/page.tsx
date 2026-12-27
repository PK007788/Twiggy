import Link from "next/link";

export default function HomePage() {
  return (
    <div className="space-y-8">
      <section className="rounded-2xl border border-zinc-200 bg-white p-8 shadow-sm">
        <p className="text-xs font-semibold uppercase tracking-wider text-orange-600">
          Phase 1 · Foundation
        </p>
        <h1 className="mt-2 text-3xl font-bold tracking-tight text-zinc-900">
          Twiggy Genie
        </h1>
        <p className="mt-3 max-w-2xl text-zinc-600">
          Multi-city food delivery backend, remote MCP server, and Genie AI
          ordering assistant with code-enforced diet, allergen, budget, and
          confirmation guardrails.
        </p>
        <div className="mt-6 flex flex-wrap gap-3">
          <Link
            href="/chat"
            className="rounded-lg bg-orange-600 px-4 py-2 text-sm font-medium text-white hover:bg-orange-700"
          >
            Open Genie Chat
          </Link>
          <Link
            href="/signup"
            className="rounded-lg border border-zinc-300 bg-white px-4 py-2 text-sm font-medium text-zinc-800 hover:bg-zinc-50"
          >
            Create Account
          </Link>
          <Link
            href="/login"
            className="rounded-lg border border-zinc-300 bg-white px-4 py-2 text-sm font-medium text-zinc-800 hover:bg-zinc-50"
          >
            Log In
          </Link>
          <Link
            href="/profile"
            className="rounded-lg border border-zinc-300 bg-white px-4 py-2 text-sm font-medium text-zinc-800 hover:bg-zinc-50"
          >
            Profile &amp; MCP Tokens
          </Link>
        </div>
      </section>

      <section className="grid gap-4 md:grid-cols-2">
        <div className="rounded-xl border border-zinc-200 bg-white p-6">
          <h2 className="font-semibold text-zinc-900">Auth &amp; Profile</h2>
          <p className="mt-1 text-sm text-zinc-600">
            Accounts store delivery city &amp; address, diet (<code>veg</code>,{" "}
            <code>jain</code>, <code>eggetarian</code>, <code>nonveg</code>),
            allergens, and default budget. Sessions use HTTP-only HMAC cookies;
            API/MCP tokens are stored only as SHA-256 hashes.
          </p>
        </div>
        <div className="rounded-xl border border-zinc-200 bg-white p-6">
          <h2 className="font-semibold text-zinc-900">Eval Token Contract</h2>
          <p className="mt-1 text-sm text-zinc-600">
            <code>POST /api/eval/token</code> provisions an isolated user from{" "}
            <code>{`{ diet, allergens, city, budget }`}</code> and returns a
            bearer token usable on <code>GET /api/profile</code> and (in Phase
            3) <code>/mcp</code>.
          </p>
        </div>
      </section>
    </div>
  );
}
