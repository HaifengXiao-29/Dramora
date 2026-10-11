import { FlaskConical } from "lucide-react";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";

/**
 * Shown while the local-development image simulator draws the images (the
 * server decides: getAvailability().imageProvider). Its images are marked
 * SIMULATED; nothing is sent to an image provider.
 */
export function SimulatedBanner() {
  return (
    <Alert role="status">
      <FlaskConical />
      <AlertTitle>Simulated images — local development only; no provider is called</AlertTitle>
      <AlertDescription>
        Images here are drawn on this machine and marked SIMULATED. Credits are charged and refunded as usual, so the
        whole flow can be tried.
      </AlertDescription>
    </Alert>
  );
}
