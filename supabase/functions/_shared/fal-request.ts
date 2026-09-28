/**
 * Card pictures are 4:3 landscape. Most fal.ai image models name that frame
 * as an image size, but Meta's Muse Image takes a width:height aspect ratio
 * instead, and left without one it picks its own frame.
 */
const ASPECT_RATIO_MODEL_PREFIXES = ['meta/muse-image'];

/** The fal.ai request body for one 4:3 card picture from the given model. */
export function falImageRequestBody(model: string, prompt: string): Record<string, unknown> {
  if (ASPECT_RATIO_MODEL_PREFIXES.some((prefix) => model.startsWith(prefix))) {
    // Muse defaults to WebP; JPEG matches the .jpg path the picture is saved under.
    return { prompt, aspect_ratio: '4:3', num_images: 1, output_format: 'jpeg' };
  }
  return { prompt, image_size: 'landscape_4_3', num_images: 1 };
}

/** Lifts the accepted picture off its plain backdrop into a transparent PNG. */
export const FAL_CUTOUT_MODEL = 'fal-ai/birefnet/v2';

/**
 * The heavy general model is slower than the light default but more accurate,
 * and it runs only once per saved picture, never on a discarded attempt.
 */
export function falCutoutRequestBody(imageUrl: string): Record<string, unknown> {
  return {
    image_url: imageUrl,
    model: 'General Use (Heavy)',
    operating_resolution: '1024x1024',
    output_format: 'png',
    refine_foreground: true,
  };
}
