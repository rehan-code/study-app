import { describe, expect, it } from 'vitest';

import { falCutoutRequestBody, falImageRequestBody } from './fal-request.ts';

describe('falImageRequestBody', () => {
  it('asks FLUX for the 4:3 landscape image size', () => {
    expect(falImageRequestBody('fal-ai/flux/schnell', 'a boy reading')).toEqual({
      prompt: 'a boy reading',
      image_size: 'landscape_4_3',
      num_images: 1,
    });
  });

  it('asks Muse Image for a 4:3 aspect ratio as a JPEG', () => {
    expect(falImageRequestBody('meta/muse-image/text-to-image', 'a boy reading')).toEqual({
      prompt: 'a boy reading',
      aspect_ratio: '4:3',
      num_images: 1,
      output_format: 'jpeg',
    });
  });

  it('never sends both framing fields', () => {
    for (const model of ['fal-ai/flux/schnell', 'meta/muse-image/text-to-image']) {
      const body = falImageRequestBody(model, 'x');
      expect('image_size' in body && 'aspect_ratio' in body).toBe(false);
    }
  });
});

describe('falCutoutRequestBody', () => {
  it('asks for a transparent PNG of the given picture', () => {
    const body = falCutoutRequestBody('https://fal.media/files/picture.jpg');
    expect(body.image_url).toBe('https://fal.media/files/picture.jpg');
    expect(body.output_format).toBe('png');
  });
});
