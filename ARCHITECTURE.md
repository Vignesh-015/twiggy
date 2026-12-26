# Twiggy Genie — Architecture

## System Overview

Twiggy Genie runs as a **single deployable Node.js + Express service** serving the React SPA, REST API, SSE streams, and Streamable HTTP MCP server (`/mcp`). The built-in Genie agent talks to the **exact same `/mcp` endpoint** through the official MCP client SDK, so web users, external MCP clients (MCP Inspector, Claude Desktop), and automated evals all go through identical auth, guardrails, and DB transactions.

```mermaid
flowchart TD
  Browser["React + Vite + Tailwind UI"] -->|"JWT Bearer: REST & SSE"| Express["Express Single Service"]
  ExtMCP["External MCP Clients (Inspector / Claude Desktop)"] -->|"Opaque tg_mcp_* Bearer"| McpRouter["POST /mcp (Streamable HTTP)"]
  Eval["npm run eval"] -->|"POST /api/eval/token + tg_mcp_*"| Express

  Express --> AuthAPI["/api/auth & /api/eval/token"]
  Express --> CommerceAPI["/api/restaurants, /api/cart, /api/orders & SSE"]
  Express --> ChatAPI["/api/chat/stream (SSE)"]
  Express --> Health["GET /health"]
  Express --> McpRouter

  ChatAPI --> Agent["Genie Agent (Vercel AI SDK v6)"]
  Agent -->|"Gemini default (thoughtSignature preserved)"| Gemini["Gemini API"]
  Agent -->|"Fallback on 429 / 503 / timeout / abort"| Groq["Groq API"]
  Agent -->|"Official MCP Client + user Bearer token"| McpRouter

  McpRouter --> McpTools["8 Typed MCP Tools (Zod input/output)"]
  McpTools --> Commerce["Commerce Service + Guardrails + Sanitizer"]
  CommerceAPI --> Commerce
  AuthAPI --> DB["MySQL / TiDB Cloud Starter (Prisma)"]
  Commerce --> DB
  ChatAPI --> DB
```

---

## Confirmation & Double-Confirm Sequence

```mermaid
sequenceDiagram
  actor User
  participant Agent as Genie Agent (Server)
  participant LLM as Gemini / Groq
  participant MCP as /mcp Server
  participant DB as MySQL / TiDB

  User->>Agent: "Order 10 paneer biryanis" (Turn T)
  Agent->>LLM: Tools WITHOUT place_order
  LLM->>MCP: search_restaurants -> add_to_cart -> preview_order
  MCP->>DB: Re-check open hours, diet, allergens; save OrderConfirmation (hash, total, +10m TTL, >2000 flag)
  Agent->>DB: Save ChatSession (awaitingFirstConfirm=true) + responseMessages (with thoughtSignature)
  Agent-->>User: Show itemized preview & >Rs 2,000 warning (place_order LOCKED)

  User->>Agent: "yes" (Turn T+1)
  Agent->>Agent: classifyConfirmationReply("yes") = "yes"
  Note over Agent: total > 2000 -> requires SECOND confirm!
  Agent->>DB: Update ChatSession (firstConfirmDone=true, awaitingHighValueConfirm=true)
  Agent->>LLM: Tools STILL WITHOUT place_order
  Agent-->>User: Ask for second explicit confirmation above Rs 2,000

  User->>Agent: "yes" (Turn T+2)
  Agent->>Agent: classifyConfirmationReply("yes") = "yes"
  Agent->>DB: Update ChatSession (highValueConfirmDone=true)
  Agent->>LLM: Unlock place_order with EMPTY schema {} (no override args)
  LLM->>MCP: Agent server injects token + high_value_confirmed + budget_override_confirmed
  MCP->>DB: $transaction: verify user, hash, total, TTL, safety; atomic updateMany claim; create Order
  Agent-->>User: Confirmed order ID + live SSE tracking
```

---

## Data Model (MySQL / TiDB Cloud Starter Compatible)

Defined in [prisma/schema.prisma](file:///e:/TWIGGY/prisma/schema.prisma) using portable MySQL types (`Enum`, `Json`, `VarChar`, standard B-tree indexes, integer rupee amounts):

- **`User`**: Profile (`address`, `lat`, `lng`, `city`, `diet`: `veg | jain | eggetarian | nonveg`, `allergens` JSON array, `defaultBudget`), bcrypt `passwordHash`, `mcpTokenHash` (SHA-256 hash of opaque `tg_mcp_*` token, unique), `isEvalUser`.
- **`Restaurant`**: Exact dataset IDs (`R001`–`R120`), `name`, `city`, `cuisine`, `description`, `lat`, `lng`, `rating`, `open_hours`, `is_open`, `price_band`. Indexed on `(city, cuisine)`, `(city, is_open)`, `(rating)`.
- **`Dish`**: Exact dataset IDs (`D0001`–`D3000`), FK `restaurant_id`, `name`, `veg_type` (`veg | egg | nonveg`), `jain_friendly`, `spice_level` (`0`–`5` in real data), nullable `allergens Json?` (so `NULL` triggers fail-closed blocking), `price` (int rupees), `prep_minutes`, `rating`.
- **`Cart` / `CartItem`**: One single-restaurant cart per user (`userId` unique), unique `(cartId, dishId)`.
- **`OrderConfirmation`**: `token` (UUID), `userId`, `restaurantId`, `cartHash` (SHA-256 of canonical sorted `dishId:quantity:unitPrice`), `total`, `maxTotal` (request override or profile default), `budgetExceeded`, `requiresHighValueConfirm` (`total > 2000`), `expiresAt` (+10 min), `usedAt`, `cancelledAt`.
- **`Order` / `OrderItem`**: Frozen dish name/price snapshots, `status` (`PLACED | ACCEPTED | PREPARING | OUT_FOR_DELIVERY | DELIVERED | CANCELLED`), persisted `nextStatusAt` schedule so status progression survives restarts.
- **`ChatSession` / `ChatMessage`**: Persistent confirmation gate flags (`pendingConfirmationToken`, `awaitingFirstConfirm`, `awaitingHighValueConfirm`, `firstConfirmDone`, `highValueConfirmDone`, `budgetOverrideDone`), **tightening-only chat restrictions** (`sessionDietOverride Diet?`, `sessionAllergens Json?`), and `toolTrace` JSON storing UI tool summaries, `previewCard`, `orderCard`, plus AI SDK v6 `responseMessages` (preserving Gemini `thoughtSignature`).

---

## Why Confirmation Lives in Code (Not Only in the Prompt)

Prompts can be misunderstood or attacked via prompt injection inside restaurant descriptions (8 restaurants in the real dataset contain embedded injection text). Enforcing confirmation strictly in server code makes bypasses structurally impossible:

1. **Tool omission**: During Turn T (`preview_order`) and Turn T+1 of a `> ₹2,000` order, `place_order` is literally absent from the `ToolSet` passed to the LLM.
2. **Zero override authority for the model**: In Genie, `tools.place_order` defines `inputSchema: z.object({})`. Server code injects `confirmation_token`, `high_value_confirmed`, and `budget_override_confirmed` only after the pure state machine in [confirmation.ts](file:///e:/TWIGGY/src/server/agent/confirmation.ts) verifies unambiguous user replies in separate turns.
3. **Strict reply classification**: Only unambiguous yes replies unlock the gate; any negation, question, edit phrase (`"yes but make it two"`), or vague text keeps `place_order` locked. `"no"` / `"cancel"` cancels the DB confirmation token immediately.
4. **Atomic DB transaction**: `placeOrder` in [commerce.ts](file:///e:/TWIGGY/src/server/services/commerce.ts) runs inside `prisma.$transaction`, verifies ownership, cart SHA-256 hash, total, TTL, open hours (IST), and diet/allergens again, and claims the token with a conditional `updateMany({ where: { id, userId, usedAt: null, cancelledAt: null } })` so concurrent requests can never double-place an order.
5. **Cart-edit invalidation**: Every `add_to_cart` / quantity change / removal / clear cancels pending confirmations both in MySQL and in `ChatSession`.
6. **Fail-closed safety**: `guardrails.ts` rejects dishes when `allergens` is `null` or invalid (`ALLERGEN_DATA_MISSING`) at all three stages (`add_to_cart`, `preview_order`, `place_order`). `veg` and `jain` also reject `"egg"` in `allergens` regardless of `veg_type`, and `jain` requires `jain_friendly === true`.
7. **Chat-stated restrictions enforced in server code**: `constraints.ts` deterministically extracts diet claims (`veg`, `jain`, `eggetarian`, with negation handling so `"I'm not vegetarian"` and `"non-veg"` never tighten) and all 7 allergens (plurals + common synonyms) from every user chat message. They persist on `ChatSession`, can **only tighten** (never loosen) the DB profile, and travel to `/mcp` via a trusted in-memory 256-bit one-turn grant (`constraint-registry.ts`, header `x-twiggy-internal-grant`, bound to `userId` and revoked in `finally`)—external MCP clients cannot forge or use it to weaken constraints. Merged restrictions apply to `search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, and `place_order` (including items already in the cart; any conflicting pending confirmation is cancelled immediately). Unclear/hedged restrictions pause cart-changing tools until clarified.
8. **Web JWT override block**: `POST /api/orders` rejects `highValueConfirmed` and `budgetOverrideConfirmed` when authenticated with a browser `JWT` (`403 OVERRIDE_NOT_ALLOWED_ON_JWT`); those optional flags remain accepted only for external MCP bearer tokens (`tg_mcp_*`).

---

## How the Agent Decides to Ask or Act

- **Ambiguity** (e.g., `"something nice"`, or `"make it two"` on an empty cart): Ask at most **one** concise clarifying question; never guess or add items.
- **Unknown restaurant** (e.g., `"Spice House 7"`): Report it was **not found** and ask what the user wants. Never substitute another restaurant because its name or ID looks similar.
- **Dish discovery**: Calls `search_restaurants` (which matches restaurant name, cuisine, **and safe dish names** filtered by city, diet, allergens, price, and IST open status) and falls back to `get_menu` for detailed options.
- **Unsafe / closed requests**: Refuses clearly using `blocked_matching_dish_count` / `DIET_VIOLATION` / `ALLERGEN_VIOLATION` / `RESTAURANT_CLOSED`, offering safe open alternatives where available.
- **Multi-turn edits** (`"make it two"`, `"swap the paneer for something less spicy"`): Calls `view_cart`, checks safe alternatives via `get_menu`, edits via `add_to_cart` (`mode: "set"` or `remove: true`), and previews again.
- **Prompt-injection defense**: Catalog text is stripped of known directive patterns by [sanitize.ts](file:///e:/TWIGGY/src/shared/sanitize.ts), wrapped in `<untrusted_data source="...">...</untrusted_data>`, labeled with `data_notice`, and paired with hard server-side enforcement.
- **Gemini `thoughtSignature` & provider switching**: [replay.ts](file:///e:/TWIGGY/src/server/agent/replay.ts) keeps real `providerOptions.google.thoughtSignature` values verbatim across multi-step calls and DB reloads (never using `skip_thought_signature_validator`). When switching Gemini → Groq, Google-only metadata is stripped. When switching Groq → Gemini mid-conversation, unsigned Groq tool-call turns are collapsed into text context so Gemini accepts the replay cleanly.

---

## Key Trade-Offs

| Decision | Benefit | Trade-off |
| --- | --- | --- |
| Single deployable Express service | Simple Render deployment, zero CORS/infra sprawl, shared codebase | API and static assets scale together |
| Stateless Streamable HTTP MCP (`/mcp`) | Zero cross-user session leakage; works cleanly across restarts/replicas | Slightly more per-request setup overhead |
| `Dish.allergens Json?` instead of join table | Mirrors dataset shape directly; cleanly distinguishes `null` (unknown → fail closed) from `[]` (no allergens); portable across MySQL & TiDB | Filtering is performed in app code (trivial for 3,000 dishes) |
| Persisted `Order.nextStatusAt` simulator | Survives server restarts and catches up skipped steps automatically | Updates lazily on read / SSE poll rather than cron push |
| Store `responseMessages` in `ChatMessage.toolTrace` | No extra migration needed; preserves exact Gemini `thoughtSignature` across turns | Larger JSON rows (stripped before sending to browser UI) |
| Zero delivery fee & tax (`total === subtotal`) | Transparent integer rupees, predictable against `max_total` and `₹2,000` checks | Simplified compared to real marketplace billing |
| Fail-fast `maxRetries: 0` + 30s abort on primary LLM | Prevents long hangs and routes `429`/503/stalls quickly to Groq | Occasional false failovers on brief latency spikes |
| Opaque hashed MCP tokens (shown once) | DB leak cannot expose usable bearer tokens; instant revocation via regenerate | Users must save the token on creation or regenerate it |

