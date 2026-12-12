import { createRoute } from "@tanstack/react-router";
import { HomeBuyingPage } from "../pages/HomeBuyingPage.tsx";
import { rootRoute } from "./root.tsx";
import { validateHomeBuyingSearch } from "./search.ts";

/** `/planning/home-buying`: the borrowing hero on shared data (story 15.1). The cash-flow
 *  glimpse hands its pill rate over as `?rate=` (story HB-13 entry 8). */
export const homeBuyingRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/planning/home-buying",
  validateSearch: validateHomeBuyingSearch,
  component: HomeBuyingPage,
});
