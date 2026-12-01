import type { AccountInfo, IPublicClientApplication } from "@azure/msal-browser";

const tenantId = process.env.NEXT_PUBLIC_ENTRA_TENANT_ID ?? "";
const clientId = process.env.NEXT_PUBLIC_ENTRA_CLIENT_ID ?? "";
const apiClientId = process.env.NEXT_PUBLIC_ENTRA_API_CLIENT_ID ?? "";
const guid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const allowedOrigins = new Set(["https://emojizzle.com", "https://www.emojizzle.com", "http://localhost:3000"]);

let application: Promise<IPublicClientApplication> | undefined;

function config() {
  if (!guid.test(tenantId) || !guid.test(clientId) || !guid.test(apiClientId)) throw new Error("Microsoft sign-in is not configured yet.");
  if (typeof window === "undefined" || !allowedOrigins.has(window.location.origin)) throw new Error("Microsoft sign-in is unavailable on this site address.");
  return { scope: `api://${apiClientId}/Admin.Access`, redirectUri: `${window.location.origin}/admin/auth/` };
}

function client(): Promise<IPublicClientApplication> {
  if (!application) {
    const { redirectUri } = config();
    application = import("@azure/msal-browser").then(({ createStandardPublicClientApplication }) => createStandardPublicClientApplication({
      auth: { clientId, authority: `https://login.microsoftonline.com/${tenantId}`, redirectUri, postLogoutRedirectUri: `${window.location.origin}/admin/` },
      cache: { cacheLocation: "sessionStorage" },
    })).catch((error: unknown) => { application = undefined; throw error; });
  }
  return application;
}

function currentAccount(instance: IPublicClientApplication): AccountInfo | null {
  const active = instance.getActiveAccount();
  if (active) return active;
  const accounts = instance.getAllAccounts();
  if (accounts.length !== 1) return null;
  instance.setActiveAccount(accounts[0]);
  return accounts[0];
}

export async function signInAdmin() {
  const { scope, redirectUri } = config();
  const instance = await client();
  const result = await instance.loginPopup({ scopes: [scope], redirectUri, prompt: "select_account" });
  if (!result.account) throw new Error("Microsoft did not return an account.");
  instance.setActiveAccount(result.account);
}

export async function signOutAdmin() {
  const instance = await client();
  const account = currentAccount(instance);
  if (account) await instance.logoutRedirect({ account, postLogoutRedirectUri: `${window.location.origin}/admin/` });
  else window.location.replace("/admin/");
}

export async function adminFetch(path: string, init: RequestInit = {}): Promise<Response> {
  const url = new URL(path, window.location.origin);
  if (url.origin !== window.location.origin || !url.pathname.startsWith("/api/") || !path.startsWith("/api/")) throw new Error("Invalid admin request destination.");
  const { scope, redirectUri } = config();
  const instance = await client();
  const account = currentAccount(instance);
  const headers = new Headers(init.headers);
  headers.delete("authorization");
  if (account) {
    try {
      const result = await instance.acquireTokenSilent({ account, scopes: [scope], redirectUri });
      headers.set("authorization", `Bearer ${result.accessToken}`);
    } catch (error) {
      const { InteractionRequiredAuthError } = await import("@azure/msal-browser");
      if (!(error instanceof InteractionRequiredAuthError)) throw error;
    }
  }
  return fetch(`${url.pathname}${url.search}`, { ...init, headers, redirect: "error" });
}

export type AdminIdentity = { authenticated: true; project: string; identity: { type: "user" | "application"; id: string; name?: string }; permissions: string[] };

export async function adminIdentity(): Promise<{ identity?: AdminIdentity; status: number }> {
  const response = await adminFetch("/api/admin/identity", { cache: "no-store" });
  return { status: response.status, ...(response.ok ? { identity: await response.json() as AdminIdentity } : {}) };
}
