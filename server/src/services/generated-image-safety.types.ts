import type { GeneratedImage } from "./cloudflare-image.service.js";

export type GeneratedImageSafetyDecision =
  | { status: "safe"; classifier: string }
  | { status: "blocked"; reasonCode: string }
  | { status: "unverified"; reasonCode: "NO_LOCAL_IMAGE_CLASSIFIER"; userSafeMessage: string };

/**
 * Contract for a future local, semantic image classifier. Structural image
 * validation is not a substitute for classification of sexual, minor, or gore
 * content. This project currently has no local classifier or model weights.
 */
export interface GeneratedImageSafetyScanner {
  inspect(image: GeneratedImage): Promise<GeneratedImageSafetyDecision>;
}
