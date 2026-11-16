import { RouterProvider } from "react-router/dom";

import { appRouter } from "@/app/router";
import { UIProvider } from "@/components/ui/ui-provider";

export function App() {
  return (
    <UIProvider>
      <RouterProvider router={appRouter} />
    </UIProvider>
  );
}

export default App;
