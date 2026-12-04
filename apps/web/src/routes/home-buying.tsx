import { createRoute } from "@tanstack/react-router";
import { HomeBuyingPage } from "../pages/HomeBuyingPage.tsx";
import { rootRoute } from "./root.tsx";

/** `/planning/home-buying`: the borrowing hero on shared data (story 15.1). */
export const homeBuyingRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/planning/home-buying",
  component: HomeBuyingPage,
});
