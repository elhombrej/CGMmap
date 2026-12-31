// The "Administración" section of the left panel, only in the admin site (/admin/). That site is the operators' map, built
// from the same code in the same deploy, so every update reaches both; what only administrators have goes in this folder.
// src/components/Sidebar.tsx loads it when __IS_ADMIN_SITE__ (vite.config.ts) is true.
//
// The page is public, so a tool that changes or reads something reserved needs its action in apps-script/Admin.gs, where
// the server refuses whoever did not sign in with the admin account.

import type { ReactElement } from "react";
import { NameVoteAdmin } from "./NameVoteAdmin";

export interface AdminToolProps {
  onNotify: (message: string, isSuccess: boolean) => void;
}

export default function AdminTools({ onNotify }: AdminToolProps): ReactElement {
  return <NameVoteAdmin onNotify={onNotify} />;
}
