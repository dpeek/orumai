import { workspacePath } from "@orumai/core";
import { Schema } from "effect";
import { ItemId } from "./items-contract.ts";

export const decisionsPath = `${workspacePath}/decisions`;
export const DecisionTab = Schema.Literals(["needs", "plan", "history"]);
export const DecisionsRoute = Schema.Struct({
  tab: DecisionTab,
  projectIds: Schema.Array(ItemId),
  id: Schema.NullOr(ItemId),
});
export type DecisionsRoute = typeof DecisionsRoute.Type;

export const decisionsHref = ({ tab, projectIds, id }: DecisionsRoute) => {
  const params = new URLSearchParams();
  if (tab !== "needs") params.set("tab", tab);
  for (const project of projectIds) params.append("project", project);
  return (
    decisionsPath + (params.size ? "?" + params : "") + (id ? "#" + id : "")
  );
};
export const decisionsRouteFor = (search: string, fragment?: string) => {
  const query = new URLSearchParams(search);
  const route = {
    tab: query.get("tab") ?? "needs",
    projectIds: [...new Set(query.getAll("project"))],
    id: fragment || null,
  };
  return Schema.is(DecisionsRoute)(route) ? route : null;
};
