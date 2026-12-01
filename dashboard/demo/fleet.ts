/**
 * The demo's fleet at scale (#102): three more fictional projects run by the
 * crew engine (`crew.ts`), so the rail, the cross-project CI health and the
 * busy backlog read as a real factory's would.
 *
 * - `storefront`: a busy shop on GitHub, five coders and every supporting
 *   role but the sentinel, about 150 open issues.
 * - `pocket`: a mobile app on Linear, two coders and a triager.
 * - `ledger-api`: a backend on Jira, three coders, a sentinel and a verifier;
 *   with no triager every issue is filed ready.
 *
 * Fictional by house rule 5: no real repo, person or company. Each project
 * numbers from bases of its own; over a long visit the ranges may run into
 * another project's, which is harmless since every project has its own
 * tracker and repository.
 *
 * Browser-safe: it imports only `./crew`.
 */
import type { CrewSpec } from "./crew";

export const STOREFRONT: CrewSpec = {
  id: "storefront",
  path: "/home/demo/storefront",
  repoUrl: "https://github.com/example-org/storefront",
  baseBranch: "main",
  tracker: { kind: "github", prefix: "#", link: "https://github.com/example-org/storefront/issues/{n}" },
  titles: [
    "Prefetch the product page when a card scrolls into view",
    "Keep the selected size when switching a product's colour",
    "Show a skeleton while the category grid loads",
    "Move the checkout summary into a server component",
    "Cache the navigation menu at the edge for an hour",
    "Add structured data for product reviews",
    "Let shoppers save a cart and come back to it by link",
    "Show the gift-wrap option only for eligible items",
    "Fix layout shift when the promo banner loads",
    "Paginate the reviews list past 20 reviews",
    "Add a size guide drawer to apparel pages",
    "Hide out-of-stock variants behind a toggle",
    "Translate the checkout errors into the shopper's language",
    "Serve product images as AVIF where the browser takes it",
    "Show recently viewed products on the home page",
    "Debounce the search box so it stops querying per keystroke",
    "Add a 'notify me' button for sold-out products",
    "Keep the scroll position when closing the quick view",
    "Show the free-shipping threshold progress in the cart",
    "Validate the coupon field before the order is placed",
  ],
  errors: [
    "Hydration mismatch on the product price block",
    "Checkout route 500s when the cart cookie is empty",
    "Image optimiser times out on a 12 MB upload",
    "Search page renders 'undefined results' for a blank query",
  ],
  tests: [
    "app/checkout/summary.test.tsx > totals the cart once",
    "app/product/variant.test.tsx > keeps the size on colour change",
    "lib/search.test.ts > ignores a blank query",
    "e2e/cart.spec.ts > saves a cart by link",
  ],
  coders: ["ada", "bo", "cleo", "dex", "eli"],
  medic: "patch",
  doctor: "doc",
  triager: "tria",
  sentinel: null,
  verifier: "veri",
  initialReady: 140,
  initialUntriaged: 10,
  openBacklogCap: 150,
  firstIssue: 12001,
  firstPr: 16001,
  firstBuild: 30001,
};

export const POCKET: CrewSpec = {
  id: "pocket",
  path: "/home/demo/pocket",
  repoUrl: "https://github.com/example-org/pocket",
  baseBranch: "main",
  tracker: { kind: "linear", prefix: "POC-", link: "https://linear.app/example-org/issue/POC-{n}" },
  titles: [
    "Keep the draft note when the app goes to the background",
    "Add pull-to-refresh on the inbox screen",
    "Show a badge count on the tab bar for unread items",
    "Ask for notification permission after the first save",
    "Support dark mode on the settings screen",
    "Let a list be reordered by long-press and drag",
    "Cache the feed for offline reading",
    "Open shared links in the in-app browser",
    "Add haptic feedback when an item is archived",
    "Show the sync status in the header",
    "Swipe left on an item to archive it",
    "Remember the last open tab across launches",
    "Resize the editor when the keyboard opens on Android",
    "Add a search bar to the archive screen",
    "Retry an upload when the connection comes back",
    "Show an empty state with a hint on a new account",
    "Let the font size follow the system setting",
  ],
  errors: [
    "Crash on launch when the cached feed is corrupt",
    "Sync loop when the device clock is behind",
  ],
  tests: [
    "src/editor/draft.test.tsx > keeps the draft on background",
    "src/sync/queue.test.ts > retries after reconnect",
    "src/list/reorder.test.tsx > moves an item down",
  ],
  coders: ["ada", "bo"],
  medic: null,
  doctor: null,
  triager: "tria",
  sentinel: null,
  verifier: null,
  initialReady: 34,
  initialUntriaged: 6,
  openBacklogCap: 40,
  firstIssue: 501,
  firstPr: 8001,
  firstBuild: 41001,
};

export const LEDGER_API: CrewSpec = {
  id: "ledger-api",
  path: "/home/demo/ledger-api",
  repoUrl: "https://github.com/example-org/ledger-api",
  baseBranch: "main",
  tracker: { kind: "jira", prefix: "LED-", link: "https://example-org.atlassian.net/browse/LED-{n}" },
  titles: [
    "Reject a journal entry whose debits and credits differ",
    "Add an endpoint to list accounts by currency",
    "Paginate the transactions endpoint with a cursor",
    "Round currency amounts with banker's rounding",
    "Return 409 when an idempotency key is reused with a new body",
    "Add a closing-balance report per month",
    "Index transactions by posted date for the report queries",
    "Validate ISO currency codes on account creation",
    "Store amounts as integer minor units, not floats",
    "Add an audit log row for every reversal",
    "Expose a health endpoint that checks the database",
    "Lock an account while its period is being closed",
    "Add OpenAPI examples for the transfer endpoint",
    "Rate-limit the export endpoint per API key",
    "Migrate the reports job to the task queue",
    "Return the running balance with each transaction",
    "Reject a transfer between accounts in different currencies",
  ],
  errors: [
    "IntegrityError on a duplicate idempotency key",
    "Timeout in the monthly report query",
    "DecimalException when converting a zero-rate currency",
    "KeyError 'currency' in the transfer serializer",
  ],
  tests: [
    "tests/test_journal.py::test_unbalanced_entry_rejected",
    "tests/test_transfers.py::test_idempotent_retry",
    "tests/test_reports.py::test_month_close_balance",
  ],
  coders: ["ada", "bo", "cleo"],
  medic: null,
  doctor: null,
  triager: null,
  sentinel: "senti",
  verifier: "veri",
  initialReady: 40,
  initialUntriaged: 0,
  openBacklogCap: 40,
  firstIssue: 2501,
  firstPr: 9001,
  firstBuild: 42001,
};
