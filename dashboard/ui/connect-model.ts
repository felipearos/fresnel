/**
 * The Connect form a Verifier or Sentinel sheet shows while the base branch
 * has no block for it: the few settings that say where the agent looks,
 * which the rules form cannot set. Every rule is left at its default, so a
 * connected agent starts in observe mode. A verifier needs the production URL,
 * a deploy source and Sentry's two slugs, a sentinel the slugs alone.
 *
 * The checks here are the plain-words face of `loop/project-config.ts`'s
 * `verifierProblems` / `sentinelProblems` for these keys; the server judges
 * again and its refusal is shown verbatim, so a form that is looser than the
 * harness still never writes a bad block.
 */
export type DeploySource = "github-deployments" | "vercel";

export interface ConnectForm {
  productionUrl: string;
  deploySource: DeploySource;
  vercelProject: string;
  sentryOrg: string;
  sentryProject: string;
}

export const EMPTY_CONNECT: ConnectForm = { productionUrl: "", deploySource: "github-deployments", vercelProject: "", sentryOrg: "", sentryProject: "" };

export type ConnectField = keyof ConnectForm;

const SENTRY_SLUG = /^[a-z0-9_-]+$/;

function isProductionUrl(value: string): boolean {
  if (/\s/.test(value)) return false;
  try {
    const url = new URL(value);
    return (url.protocol === "https:" || url.protocol === "http:") && url.hostname !== "" && url.username === "" && url.password === "";
  } catch {
    return false;
  }
}

/** Each field's problem in plain words; a sentinel asks only for Sentry. */
export function connectProblems(form: ConnectForm, kind: "verifier" | "sentinel"): Partial<Record<ConnectField, string>> {
  const out: Partial<Record<ConnectField, string>> = {};
  if (kind === "verifier") {
    if (!isProductionUrl(form.productionUrl.trim())) out.productionUrl = "Enter the full address, e.g. https://app.example.com.";
    if (form.deploySource === "vercel" && form.vercelProject.trim() === "") out.vercelProject = "Enter the Vercel project id or name.";
  }
  for (const key of ["sentryOrg", "sentryProject"] as const) {
    if (!SENTRY_SLUG.test(form[key].trim())) out[key] = "Use the Sentry slug: lowercase letters, digits, - or _.";
  }
  return out;
}

/** The `connect` object the route sends to `project-config --connect-*`, or null while a field has a problem. */
export function connectionFromForm(form: ConnectForm, kind: "verifier" | "sentinel"): Record<string, unknown> | null {
  if (Object.keys(connectProblems(form, kind)).length > 0) return null;
  const sentry = { org: form.sentryOrg.trim(), project: form.sentryProject.trim() };
  if (kind === "sentinel") return { reporter: { kind: "sentry", ...sentry } };
  return {
    productionUrl: form.productionUrl.trim(),
    deploy: form.deploySource === "vercel" ? { source: "vercel", project: form.vercelProject.trim() } : { source: "github-deployments" },
    sentry,
  };
}

/** How many fields differ from the empty form: what a close would drop. */
export const connectChanged = (form: ConnectForm): number =>
  (Object.keys(EMPTY_CONNECT) as ConnectField[]).filter((key) => form[key].trim() !== EMPTY_CONNECT[key]).length;
