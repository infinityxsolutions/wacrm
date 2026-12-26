"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { Building2, Check } from "lucide-react";
import { toast } from "sonner";
import { announceAccountSwitch } from "@/hooks/use-account-switch-sync";
import {
  DropdownMenuItem,
  DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";

interface Switchable {
  id: string;
  name: string;
  access: "owner" | "platform";
  current: boolean;
}

/**
 * "Switch account" entries for the account menu. Renders nothing unless the
 * person can reach more than one account (they own several, or they are the
 * platform owner), so ordinary users never see it. A switch applies to this
 * browser only; other browsers and devices on the same login are left alone.
 */
export function AccountSwitcher() {
  const t = useTranslations("Header");
  const [accounts, setAccounts] = useState<Switchable[]>([]);
  const [busyId, setBusyId] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch("/api/account/switch");
        if (!res.ok) return;
        const data = (await res.json()) as { accounts?: Switchable[] };
        if (!cancelled) setAccounts(data.accounts ?? []);
      } catch {
        // The menu simply stays without the switcher.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  if (accounts.length < 2) return null;

  async function switchTo(id: string) {
    setBusyId(id);
    try {
      const res = await fetch("/api/account/switch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ accountId: id }),
      });
      if (!res.ok) {
        toast.error(t("switchFailed"));
        return;
      }
      announceAccountSwitch(id);
      // Everything on screen belongs to the old account: start clean.
      // eslint-disable-next-line @next/next/no-location-assign-relative-destination -- a full reload is the point: it drops every cached screen of the old account
      window.location.href = "/dashboard";
    } catch {
      toast.error(t("switchFailed"));
    } finally {
      setBusyId(null);
    }
  }

  return (
    <>
      <DropdownMenuSeparator className="bg-border" />
      <p className="px-2 pt-1 text-xs font-medium text-muted-foreground">{t("switchAccount")}</p>
      {accounts.map((a) => (
        <DropdownMenuItem
          key={a.id}
          disabled={busyId !== null}
          onClick={() => {
            if (!a.current) void switchTo(a.id);
          }}
          className="text-popover-foreground focus:bg-accent focus:text-accent-foreground"
        >
          {a.current ? <Check className="size-4" /> : <Building2 className="size-4" />}
          <span className="truncate">{a.name}</span>
          {a.access === "platform" && (
            <span className="ml-auto text-xs text-muted-foreground">{t("switchClient")}</span>
          )}
        </DropdownMenuItem>
      ))}
    </>
  );
}
