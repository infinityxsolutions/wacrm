"use client";

import { useEffect } from "react";

const CHANNEL = "account-switched";

/** Tell every other tab of this browser that the active account changed. */
export function announceAccountSwitch(accountId: string) {
  if (typeof BroadcastChannel === "undefined") return;
  const channel = new BroadcastChannel(CHANNEL);
  channel.postMessage(accountId);
  channel.close();
}

/**
 * Tabs of one browser share a sign-in, so a switch in one moves them all. A tab
 * left showing the old account would save its forms into the new one; reload it.
 */
export function useAccountSwitchSync() {
  useEffect(() => {
    if (typeof BroadcastChannel === "undefined") return;
    const channel = new BroadcastChannel(CHANNEL);
    channel.onmessage = () => {
      window.location.assign("/dashboard");
    };
    return () => channel.close();
  }, []);
}
