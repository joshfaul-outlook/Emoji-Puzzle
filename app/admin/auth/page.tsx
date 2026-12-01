"use client";

import { useEffect } from "react";
import { broadcastResponseToMainFrame } from "@azure/msal-browser/redirect-bridge";

let processing = false;

export default function AdminAuthCallback() {
  useEffect(() => {
    if (processing) return;
    processing = true;
    void broadcastResponseToMainFrame().catch(() => { processing = false; });
  }, []);
  return <main className="utility-page"><h1>Completing sign-in…</h1></main>;
}
