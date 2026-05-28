import { api } from "encore.dev/api";

import type {
  CreateWorkItemRequest,
  DependencyRequest,
  ManagerDashboardResponse,
  NextWorkItemResponse,
  UpdateWorkItemRequest,
  WorkItemStatusRequest,
} from "@manager/contracts";

import {
  addBlockedBy,
  addBlocks,
  createWorkItem,
  getDashboard,
  nextWorkItem,
  removeBlockedBy,
  removeBlocks,
  resetManagerState,
  setWorkItemStatus,
  updateWorkItem,
} from "./store";

interface EmptyParams {}

interface WorkItemParams {
  workItemId: string;
}

export const getDashboardEndpoint = api<EmptyParams, ManagerDashboardResponse>(
  { method: "GET", path: "/dashboard", expose: true },
  async () => getDashboard(),
);

export const resetManagerEndpoint = api<EmptyParams, ManagerDashboardResponse>(
  { method: "POST", path: "/reset", expose: true },
  async () => {
    await resetManagerState();
    return getDashboard();
  },
);

export const createWorkItemEndpoint = api<CreateWorkItemRequest, ManagerDashboardResponse>(
  { method: "POST", path: "/work-items", expose: true },
  async (request) => {
    await createWorkItem(request);
    return getDashboard();
  },
);

export const updateWorkItemEndpoint = api<UpdateWorkItemRequest & WorkItemParams, ManagerDashboardResponse>(
  { method: "POST", path: "/work-items/:workItemId", expose: true },
  async (request) => {
    await updateWorkItem({ ...request, workItemId: request.workItemId });
    return getDashboard();
  },
);

export const setWorkItemStatusEndpoint = api<WorkItemStatusRequest & WorkItemParams, ManagerDashboardResponse>(
  { method: "POST", path: "/work-items/:workItemId/status", expose: true },
  async (request) => {
    await setWorkItemStatus(request.workItemId, request.status);
    return getDashboard();
  },
);

export const addBlocksEndpoint = api<DependencyRequest & WorkItemParams, ManagerDashboardResponse>(
  { method: "POST", path: "/work-items/:workItemId/blocks", expose: true },
  async (request) => {
    await addBlocks({ workItemId: request.workItemId, targetId: request.targetId });
    return getDashboard();
  },
);

export const removeBlocksEndpoint = api<DependencyRequest & WorkItemParams, ManagerDashboardResponse>(
  { method: "POST", path: "/work-items/:workItemId/blocks/remove", expose: true },
  async (request) => {
    await removeBlocks({ workItemId: request.workItemId, targetId: request.targetId });
    return getDashboard();
  },
);

export const addBlockedByEndpoint = api<DependencyRequest & WorkItemParams, ManagerDashboardResponse>(
  { method: "POST", path: "/work-items/:workItemId/blocked-by", expose: true },
  async (request) => {
    await addBlockedBy({ workItemId: request.workItemId, targetId: request.targetId });
    return getDashboard();
  },
);

export const removeBlockedByEndpoint = api<DependencyRequest & WorkItemParams, ManagerDashboardResponse>(
  { method: "POST", path: "/work-items/:workItemId/blocked-by/remove", expose: true },
  async (request) => {
    await removeBlockedBy({ workItemId: request.workItemId, targetId: request.targetId });
    return getDashboard();
  },
);

export const nextWorkItemEndpoint = api<EmptyParams, NextWorkItemResponse>(
  { method: "GET", path: "/work-items/next", expose: true },
  async () => ({ item: await nextWorkItem() }),
);
