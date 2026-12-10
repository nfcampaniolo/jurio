import { BrowserRouter as Router, useLocation, useRoutes } from "react-router-dom";
import { Suspense } from "react";

import { appRoutes } from "@/routes/routes";
import ScrollToTop from "@/shared/components/ScrollToTop";
import { AuthLoader } from "@/routes/AuthLoader";
import { OnboardingPopups } from "@/features/onboarding/OnboardingPopups";
import { AppErrorBoundary } from "@/shared/components/AppErrorBoundary";

function AppRouter() {
  const location = useLocation();
  const element = useRoutes(appRoutes);
  // Un errore in una pagina non blocca le altre: cambiando percorso il boundary si azzera.
  return <AppErrorBoundary resetKey={location.pathname}>{element}</AppErrorBoundary>;
}

export default function App() {
  return (
    <Router>
      <Suspense fallback={<AuthLoader />}>
        <ScrollToTop />
        <AppRouter />
        <OnboardingPopups />
      </Suspense>
    </Router>
  );
}
