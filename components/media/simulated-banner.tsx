import { FlaskConical } from "lucide-react";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { EN_APP, type AppI18n } from "@/lib/i18n/app";

/**
 * Shown while a local-development simulator makes the media (the server
 * decides: getAvailability().imageProvider / .video.provider). Its images and
 * clips are marked SIMULATED; nothing is sent to a provider. The banner is
 * UI copy (the `media.simulated` dictionary); the SIMULATED marker inside
 * the files is data and stays as it is.
 */

export type SimulatedMedia = "images" | "clips" | "images-and-clips";

export function SimulatedBanner({ media = "images", i18n = EN_APP }: { media?: SimulatedMedia; i18n?: AppI18n }) {
  const copy = i18n.m.media.simulated[media];
  return (
    <Alert role="status">
      <FlaskConical />
      <AlertTitle>{copy.title}</AlertTitle>
      <AlertDescription>{copy.description}</AlertDescription>
    </Alert>
  );
}
