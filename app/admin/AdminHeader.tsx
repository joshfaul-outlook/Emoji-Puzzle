"use client";

import { dismissAdminKeyboard } from "../../lib/admin-ui";
import { signOutAdmin } from "../../lib/admin-auth";

export function AdminHeader({ title, identity }: { title: string; identity?: string }) {
  async function logout() {
    dismissAdminKeyboard();
    await signOutAdmin();
  }

  return (
    <header className="admin-header">
      <a className="brand" href="/admin/">emojizzle</a>
      <span className="admin-header-title">{title}{identity ? ` · ${identity}` : ""}</span>
      <button className="quiet-button" type="button" onClick={logout}>Log out</button>
    </header>
  );
}
