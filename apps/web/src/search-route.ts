import { Route } from "effect/ui";
import { searchPath } from "./search-contract.ts";

export const SearchRoute = Route.union({ List: Route.make(searchPath) });
