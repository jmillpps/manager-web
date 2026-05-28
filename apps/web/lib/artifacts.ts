import type { FlatWorkItem, WorkItem } from "@manager/contracts";

export function statusLabel(value: string): string {
  if (value === "review") {
    return "Review";
  }
  if (value === "in_review") {
    return "In Review";
  }
  return value.split("_").map((part) => part[0]?.toUpperCase() + part.slice(1)).join(" ");
}

export function completionText(total: number, closed: number): string {
  return total === 0 ? "0/0 closed" : `${closed}/${total} closed`;
}

export function selectFirstWorkable(items: FlatWorkItem[]): FlatWorkItem | undefined {
  return items.find((entry) => entry.item.status === "open" && entry.childCount === 0 && entry.blockersResolved);
}

export function flattenWorkItems(items: WorkItem[]): WorkItem[] {
  return items.flatMap((item) => [item, ...flattenWorkItems(item.children)]);
}
