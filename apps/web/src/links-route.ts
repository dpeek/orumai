import { Route } from "effect/ui";
import { ItemId, linksPage } from "./items-contract.ts";

export const LinksRoute = Route.union({
  List: Route.make(linksPage),
  Detail: Route.make(`${linksPage}/:id`, { params: { id: ItemId } }),
});
