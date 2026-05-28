import type { ManagerDashboardResponse } from "@manager/contracts";

import { ManagerDashboard } from "../components/ManagerDashboard";

const apiBase = process.env.NEXT_PUBLIC_MANAGER_API_BASE ?? "http://localhost:4000";

export default async function Home() {
  const dashboard = await loadDashboard();
  return <ManagerDashboard initialDashboard={dashboard} apiBase={apiBase} />;
}

async function loadDashboard(): Promise<ManagerDashboardResponse> {
  const response = await fetch(`${apiBase}/dashboard`, {
    cache: "no-store"
  });
  if (!response.ok) {
    throw new Error(`manager backend returned ${response.status}`);
  }
  return response.json() as Promise<ManagerDashboardResponse>;
}
