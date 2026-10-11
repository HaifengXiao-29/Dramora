import { FlaskConical } from "lucide-react";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";

/**
 * Shown while a local-development simulator makes the media (the server
 * decides: getAvailability().imageProvider / .video.provider). Its images and
 * clips are marked SIMULATED; nothing is sent to a provider.
 */

export type SimulatedMedia = "images" | "clips" | "images-and-clips";

const COPY: Record<SimulatedMedia, { title: string; description: string }> = {
  images: {
    title: "Simulated images — local development only; no provider is called",
    description:
      "Images here are drawn on this machine and marked SIMULATED. Credits are charged and refunded as usual, so the whole flow can be tried.",
  },
  clips: {
    title: "Simulated clips — local development only; no provider is called",
    description:
      "Clips here are made on this machine and marked SIMULATED: a still frame, with a silent soundtrack when sound is on. Credits are charged and refunded as usual, so the whole flow can be tried.",
  },
  "images-and-clips": {
    title: "Simulated images and clips — local development only; no provider is called",
    description:
      "Images and clips here are made on this machine and marked SIMULATED (a clip is a still frame, with a silent soundtrack when sound is on). Credits are charged and refunded as usual, so the whole flow can be tried.",
  },
};

export function SimulatedBanner({ media = "images" }: { media?: SimulatedMedia }) {
  const copy = COPY[media];
  return (
    <Alert role="status">
      <FlaskConical />
      <AlertTitle>{copy.title}</AlertTitle>
      <AlertDescription>{copy.description}</AlertDescription>
    </Alert>
  );
}
