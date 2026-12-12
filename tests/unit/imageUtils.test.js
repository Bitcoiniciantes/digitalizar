import { afterEach, describe, expect, it, vi } from 'vitest';
import { decodeImageWithExif } from '../../src/utils/imageUtils.js';
import { ObjectUrlRegistry } from '../../src/utils/fileUtils.js';

const originalCreate = URL.createObjectURL;
const originalRevoke = URL.revokeObjectURL;
const originalImage = globalThis.Image;
const originalCreateImageBitmap = globalThis.createImageBitmap;

class FakeImage {
  constructor() {
    this.naturalWidth = 800;
    this.naturalHeight = 1000;
    this.width = 800;
    this.height = 1000;
  }
  set src(_value) {
    setTimeout(() => {
      if (typeof this.onload === 'function') this.onload();
    }, 30);
  }
}

afterEach(() => {
  URL.createObjectURL = originalCreate;
  URL.revokeObjectURL = originalRevoke;
  if (originalImage === undefined) delete globalThis.Image;
  else globalThis.Image = originalImage;
  if (originalCreateImageBitmap === undefined) delete globalThis.createImageBitmap;
  else globalThis.createImageBitmap = originalCreateImageBitmap;
});

describe('decodeImageWithExif — ObjectURL local isolada da limpeza de UI', () => {
  it('revokeAll() do registry no meio do decode não revoga a URL local do processamento', async () => {
    // Força o fallback <img> (URL local) e observa create/revoke
    delete globalThis.createImageBitmap;
    globalThis.Image = FakeImage;

    const created = [];
    const revoked = [];
    let counter = 0;
    URL.createObjectURL = () => {
      const url = `blob:test-${++counter}`;
      created.push(url);
      return url;
    };
    URL.revokeObjectURL = vi.fn((url) => {
      revoked.push(url);
    });

    const registry = new ObjectUrlRegistry();
    const uiUrl = registry.create(new Blob(['ui'], { type: 'image/jpeg' }));

    const jpegBlob = new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xd9, 0x00])], { type: 'image/jpeg' });
    const decodePromise = decodeImageWithExif(jpegBlob);

    // Espera a URL local do decode existir e revoga TODAS as URLs de UI no meio do decode
    await vi.waitFor(() => {
      expect(created.some((u) => u !== uiUrl)).toBe(true);
    });
    const localUrl = created.find((u) => u !== uiUrl);
    registry.revokeAll();

    expect(revoked).toContain(uiUrl);
    expect(revoked).not.toContain(localUrl);

    const decoded = await decodePromise;
    try {
      expect(decoded.width).toBe(800);
      expect(decoded.height).toBe(1000);
    } finally {
      decoded.release();
    }

    // Só o release() do próprio decode revoga a URL local
    expect(revoked).toContain(localUrl);
  });
});
